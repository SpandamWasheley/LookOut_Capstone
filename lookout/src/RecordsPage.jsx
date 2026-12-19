import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { CheckCircle, X, MapPin, Clock, Shield, Search, FileText, ArrowUpDown } from "lucide-react";
import { violationDisplay, resolveViolationType } from "./constants/violationTypes";
import { ViolationModal } from "./ViolationModal";
import { mapAlert } from "./alertModel";
import { NotificationBell } from "./NotificationBell";
import { TypeFilterDropdown } from "./TypeFilterDropdown";
import { OutcomeFilterDropdown } from "./OutcomeFilterDropdown";
import { DateFilterDropdown } from "./DateFilterDropdown";
import { DispatcherFilterDropdown } from "./DispatcherFilterDropdown";
import { getAllAlerts, updateAlert, getDispatchers } from "./api";
import { SkeletonTableRows } from "./Skeletons";

const outcomeConfig = {
  resolved:     { label: "Resolved",  color: "#10b981", bg: "rgba(16,185,129,0.1)",  icon: CheckCircle },
  acknowledged: { label: "Dismissed", color: "#64748b", bg: "rgba(100,116,139,0.1)", icon: X },
};

function formatFull(ts) {
  // 12-hour, matching formatTime/formatDateTime elsewhere in the dashboard —
  // this used to read as military time (hour12: false), which nothing else
  // in the app does.
  return new Date(ts).toLocaleString("en-PH", {
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

export function RecordsPage({ user, onOpenAlerts = () => {} }) {
  const isAdmin = user?.role === "admin";

  // Every alert, not only the finished ones: the header's notification bell
  // needs the ones still waiting to be reviewed. Filtering one polled list two
  // ways beats polling the same endpoint twice, and it cannot drift.
  const [allAlerts, setAllAlerts] = useState([]);
  // False until the first fetch settles, so the empty state is not shown while loading.
  const [loaded, setLoaded] = useState(false);
  const [typeFilter, setTypeFilter] = useState(new Set());
  const [outcomeFilter, setOutcomeFilter] = useState(new Set());
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortOrder, setSortOrder] = useState("newest");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const searchPending = deferredSearch !== search;
  const [selected, setSelected] = useState(null);
  const [toast, setToast] = useState(null);
  // Admin-only "filter by dispatcher" — the pool of accounts it can match
  // against. Fetched once; who is or isn't a dispatcher doesn't change
  // mid-session the way alerts do.
  const [dispatchers, setDispatchers] = useState([]);
  const [dispatcherFilter, setDispatcherFilter] = useState(null);

  useEffect(() => {
    const refresh = () => {
      // ?closed=1 restricts to resolved+acknowledged only — active/dispatched
      // alerts are not shown here and downloading them wastes bandwidth. The
      // server also silently excludes another dispatcher's dismissed alerts
      // here (AlertViewSet.get_queryset) — this response is already scoped
      // to what THIS account may see.
      getAllAlerts({ closed: 1 })
        .then((res) => setAllAlerts((res.results ?? res).map(mapAlert)))
        .catch(() => {})
        .finally(() => setLoaded(true));
    };
    refresh();
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    getDispatchers().then((res) => setDispatchers(res.results ?? res)).catch(() => {});
  }, [isAdmin]);

  const toggleType = (code) => setTypeFilter((prev) => {
    const next = new Set(prev);
    next.has(code) ? next.delete(code) : next.add(code);
    return next;
  });
  const toggleOutcome = (key) => setOutcomeFilter((prev) => {
    const next = new Set(prev);
    next.has(key) ? next.delete(key) : next.add(key);
    return next;
  });

  const finishedAlerts = allAlerts.filter((a) => a.status === "acknowledged" || a.status === "resolved");

  const records = useMemo(() => finishedAlerts.filter((a) => {
    if (outcomeFilter.size > 0 && !outcomeFilter.has(a.status)) return false;
    if (typeFilter.size > 0 && !typeFilter.has(resolveViolationType({ code: a.type }).code)) return false;
    if (dateFrom || dateTo) {
      const t = new Date(a.timestamp);
      if (dateFrom && t < new Date(`${dateFrom}T00:00:00`)) return false;
      if (dateTo && t > new Date(`${dateTo}T23:59:59.999`)) return false;
    }
    // Whatever that dispatcher touched — assigned it, or closed it out.
    if (isAdmin && dispatcherFilter
      && a.assignedById !== dispatcherFilter && a.reviewedById !== dispatcherFilter) return false;
    const typeLabel = violationDisplay(a.type).label;
    const matchSearch =
      !deferredSearch ||
      typeLabel.toLowerCase().includes(deferredSearch.toLowerCase()) ||
      a.id.toLowerCase().includes(deferredSearch.toLowerCase()) ||
      a.officersAssignedNames.some((name) => name.toLowerCase().includes(deferredSearch.toLowerCase()));
    return matchSearch;
  }), [finishedAlerts, outcomeFilter, typeFilter, dateFrom, dateTo, isAdmin, dispatcherFilter, deferredSearch]);

  // The visible order only — doesn't affect which rows match, so it's kept
  // separate from the filter above instead of one combined pass.
  //
  // Ordered by WHEN IT WAS CLOSED (reviewedAt), not by the original
  // detection timestamp — this is an archive of completed actions, so
  // "newest" has to mean "most recently resolved/dismissed". An alert
  // detected hours ago but just resolved belongs at the top; one detected
  // minutes ago but resolved a day later does not. Falls back to `timestamp`
  // for the rare row with no reviewedAt on record.
  const sorted = [...records].sort((a, b) => {
    const at = new Date(a.reviewedAt || a.timestamp);
    const bt = new Date(b.reviewedAt || b.timestamp);
    return sortOrder === "oldest" ? at - bt : bt - at;
  });

  const resolvedCount  = finishedAlerts.filter((a) => a.status === "resolved").length;
  const dismissedCount = finishedAlerts.filter((a) => a.status === "acknowledged").length;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 h-14 flex-shrink-0"
        style={{ borderBottom: "1px solid var(--border)" }}>
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-bold" style={{ color: "var(--foreground)" }}>Records</h1>
          <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>Completed violations archive</span>
        </div>
        {/* The resolved/dismissed tallies that used to sit here are the two
            KPI cards immediately below, so this is the bell instead: what is
            still waiting to be reviewed, which an archive page cannot show. */}
        <NotificationBell alerts={allAlerts} onOpenAlerts={onOpenAlerts} />
      </div>

      <div className="flex-1 overflow-hidden flex flex-col px-6 py-5 gap-4">
        {/* KPIs — always the unfiltered totals of what this account can see,
            same as before; they don't move when a filter narrows the table. */}
        <div className="grid grid-cols-3 gap-3 flex-shrink-0">
          {[
            { label: "Total Records", value: finishedAlerts.length, color: "#f59e0b" },
            { label: "Resolved",      value: resolvedCount,         color: "#10b981" },
            { label: "Dismissed",     value: dismissedCount,        color: "#64748b" },
          ].map((s) => (
            <div key={s.label} className="rounded-xl p-4 text-center"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)" }}>
              <div className="text-2xl font-semibold leading-none" style={{ color: s.color }}>{s.value}</div>
              <div className="text-[13px] mt-1.5" style={{ color: "var(--muted-foreground)" }}>{s.label}</div>
            </div>
          ))}
        </div>

        {/* Controls — same family of control as the Violations tab: search
            grows on the left, filters sit together on the right. */}
        <div className="flex items-center flex-wrap gap-x-3 gap-y-2 flex-shrink-0">
          <div className="relative flex-1 min-w-[12rem] max-w-[400px] mr-3">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: "var(--muted-foreground)" }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by type, officer, or ID…"
              className="w-full pl-8 pr-3 py-1.5 rounded-lg text-[14px] outline-none"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            />
          </div>

          <div className="flex items-center flex-wrap gap-1.5 ml-auto min-w-0">
            <OutcomeFilterDropdown
              selected={outcomeFilter}
              onToggle={toggleOutcome}
              onClear={() => setOutcomeFilter(new Set())}
            />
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
            {isAdmin && (
              <DispatcherFilterDropdown
                dispatchers={dispatchers}
                selected={dispatcherFilter}
                onSelect={setDispatcherFilter}
              />
            )}
            <button
              onClick={() => setSortOrder((o) => (o === "newest" ? "oldest" : "newest"))}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[14px] font-medium transition-all whitespace-nowrap flex-shrink-0"
              title={sortOrder === "newest" ? "Showing latest first — click for oldest first" : "Showing oldest first — click for latest first"}
              style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}
            >
              <ArrowUpDown size={12} /> {sortOrder === "newest" ? "Latest" : "Oldest"}
            </button>

            {/* The FILTERED count, not finishedAlerts.length — so narrowing
                to one dispatcher (or a date range, type, outcome) shows how
                many records that slice actually has, same as the Violations
                tab's count next to its own sort toggle. */}
            <span className="text-[14px] whitespace-nowrap flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>
              {sorted.length} record{sorted.length !== 1 ? "s" : ""}
            </span>
          </div>
        </div>

        {/* Table */}
        {/* The frame clips to its rounded corners; the scroller inside keeps its bar off them. */}
        <div className="flex-1 min-h-0 rounded-xl overflow-hidden" style={{ border: "1px solid var(--border)" }}>
        <div className="h-full overflow-y-auto scrollbar-visible inset-scroll lk-results" data-pending={searchPending || undefined}>
          {/* Header */}
          <div
            className="grid gap-x-4 px-4 py-2.5 text-[13px] font-semibold sticky top-0"
            style={{
              gridTemplateColumns: "2.2fr 2.6fr 1.1fr 0.8fr 0.3fr",
              color: "var(--muted-foreground)",
              background: "var(--card)",
              borderBottom: "1px solid var(--border)",
              zIndex: 1,
            }}
          >
            <span>Violation</span>
            <span>Details</span>
            <span>Officer</span>
            <span>Outcome</span>
            <span />
          </div>

          {sorted.map((alert, idx) => {
            const vcfg = violationDisplay(alert.type);
            const oc = outcomeConfig[alert.status] ?? outcomeConfig["acknowledged"];
            const OcIcon = oc.icon;
            // The officer closed out their OWN assignment — repeating their
            // name back as "Reviewed by" would just echo the Officer column,
            // so this line shows who dispatched them instead (new info, not
            // a repeat). Falls back to "Reviewed by" if nobody is on record
            // as having assigned it (alerts predating this, or a
            // self-accepted assignment with no dispatcher action).
            const showAssignedInstead = alert.reviewedByIsAssignedOfficer && alert.assignedByName;
            return (
              <div
                key={alert.id}
                onClick={() => setSelected(alert)}
                className="record-row lk-row-in grid gap-x-4 px-4 py-3 items-center cursor-pointer group"
                style={{
                  gridTemplateColumns: "2.2fr 2.6fr 1.1fr 0.8fr 0.3fr",
                  borderBottom: idx < sorted.length - 1 ? "1px solid var(--border)" : "none",
                  background: "var(--card)",
                }}
              >
                {/* Type */}
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-md flex items-center justify-center flex-shrink-0"
                    style={{ background: vcfg.bg }}>
                    <vcfg.icon size={14} style={{ color: vcfg.color }} />
                  </div>
                  <div>
                    <div className="text-[14px] font-medium leading-none" style={{ color: "var(--foreground)" }}>{vcfg.label}</div>
                    <div className="text-[12px] mt-0.5"
                      style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace" }}>{alert.id}</div>
                  </div>
                </div>

                {/* Zone + time */}
                <div>
                  <div className="text-[14px] text-white flex items-center gap-1">
                    <MapPin size={9} style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
                    {/* The camera's own address, when one is set in Live Feeds —
                        "Uploaded footage" (a -TEST camera, no real address)
                        never gets one tacked on. */}
                    {alert.cameraZone}
                    {alert.cameraZone !== "Uploaded footage" && alert.cameraAddress
                      ? ` · ${alert.cameraAddress}` : ""}
                  </div>
                  <div className="text-[12px] mt-0.5 flex items-center gap-1"
                    style={{ color: "var(--muted-foreground)" }}>
                    <Clock size={9} /> {formatFull(alert.timestamp)}
                  </div>
                  {/* Who reviewed the footage and closed this alert. A record
                      saying a violation was dismissed, without saying who
                      dismissed it, is not an audit trail. */}
                  {alert.reviewedBy && (
                    <div className="text-[12px] mt-0.5 flex items-center gap-1 whitespace-nowrap"
                      style={{ color: "var(--muted-foreground)" }}>
                      <Shield size={11} style={{ flexShrink: 0 }} />
                      <span>
                        {/* Each label carries ITS OWN timestamp — assigning
                            and reviewing happen at different moments, and
                            reviewedAt must never stand in for assignedAt
                            (or vice versa) just because this line swapped
                            which one it's showing. */}
                        {showAssignedInstead ? "Assigned by" : "Reviewed by"}{" "}
                        <span style={{ color: "var(--foreground)", fontWeight: 500 }}>
                          {showAssignedInstead ? alert.assignedByName : alert.reviewedBy}
                        </span>
                        {showAssignedInstead
                          ? (alert.assignedAt ? ` · ${formatFull(alert.assignedAt)}` : "")
                          : (alert.reviewedAt ? ` · ${formatFull(alert.reviewedAt)}` : "")}
                      </span>
                    </div>
                  )}
                  {/* Admin-only: the full provenance, not just whichever one
                      line above picked. A dispatcher only needs to know this
                      is handled and by whom; an admin auditing the system
                      needs BOTH who dispatched it and who closed it, even
                      when — unlike the line above — those are different
                      people. */}
                  {isAdmin && !showAssignedInstead && alert.assignedByName && (
                    <div className="text-[12px] mt-0.5 flex items-center gap-1 whitespace-nowrap"
                      style={{ color: "var(--muted-foreground)" }}>
                      <Shield size={11} style={{ flexShrink: 0 }} />
                      <span>
                        Assigned by{" "}
                        <span style={{ color: "var(--foreground)", fontWeight: 500 }}>
                          {alert.assignedByName}
                        </span>
                        {alert.assignedAt ? ` · ${formatFull(alert.assignedAt)}` : ""}
                      </span>
                    </div>
                  )}
                </div>

                {/* Officer */}
                <div className="text-[14px] flex items-center gap-1.5" style={{ color: "var(--muted-foreground)" }}>
                  {alert.officersAssignedNames.length > 0
                    ? <>
                        <Shield size={10} style={{ color: "#3b82f6", flexShrink: 0 }} />
                        {alert.officersAssignedNames[0].split(",")[0]}
                        {alert.officersAssignedNames.length > 1 && ` +${alert.officersAssignedNames.length - 1}`}
                      </>
                    : <span style={{ color: "var(--muted-foreground)" }}>—</span>
                  }
                </div>

                {/* Outcome */}
                <div>
                  <span className="flex items-center gap-1.5 w-fit text-[13px] font-medium px-2 py-1 rounded-md"
                    style={{ background: oc.bg, color: oc.color }}>
                    <OcIcon size={10} /> {oc.label}
                  </span>
                </div>

                {/* View */}
                <div className="flex justify-end">
                  <span className="text-[13px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center gap-1 px-2 py-1 rounded-md"
                    style={{ color: "#3b82f6", background: "rgba(59,130,246,0.10)" }}>
                    <FileText size={10} /> View
                  </span>
                </div>
              </div>
            );
          })}

          {!loaded && <SkeletonTableRows label="Loading records" />}
          {loaded && sorted.length === 0 && (
            <div className="flex flex-col items-center justify-center py-16 gap-2"
              style={{ background: "var(--card)" }}>
              <FileText size={28} style={{ color: "var(--muted-foreground)" }} />
              <div className="text-sm font-medium text-white">No records found</div>
              <div className="text-xs" style={{ color: "var(--muted-foreground)" }}>Try adjusting the filter or search</div>
            </div>
          )}
        </div>
        </div>
      </div>

      {toast && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[70] flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium shadow-xl"
          style={{ background: "rgba(16,185,129,0.15)", border: "1px solid rgba(16,185,129,0.25)", color: "#10b981", backdropFilter: "blur(8px)" }}>
          <CheckCircle size={13} /> {toast}
        </div>
      )}

      {selected && (
        <ViolationModal
          alert={selected}
          assignedOfficerNames={selected.officersAssignedNames ?? []}
          onReopen={async () => {
            await updateAlert(selected.dbId, { status: "active", officers_assigned: [] });
            setSelected(null);          // it leaves Records and returns to Violations
            setToast("1 alert reopened");
            setTimeout(() => setToast(null), 3000);
          }}
          onDismiss={() => {}}
          onDispatch={() => {}}
          onResolved={() => {}}
          onClose={() => setSelected(null)}
          userRole={user?.role}
        />
      )}
    </div>
  );
}
