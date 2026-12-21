import { useEffect, useRef, useState } from "react";
import { Maximize2, WifiOff, LayoutGrid, Check, X, Upload, Loader2, CheckCircle2, AlertTriangle, History, Shapes, Ban, Link2, Video } from "lucide-react";
import { getAlerts, getCameras, getCameraSnapshotUrl, getDetectionJobs, cancelDetectionJob } from "./api";
import { UploadDetectionModal } from "./UploadDetectionModal";
import { DetectionJobHistoryModal } from "./DetectionJobHistoryModal";
import { useTestingTools } from "./useTestingTools";
import { LiveMonitor } from "./LiveMonitor";
import { EdgeEditorModal } from "./EdgeEditorModal";
import { CameraStreamModal } from "./CameraStreamModal";
import { RecordingsModal } from "./RecordingsModal";
import { NoticeDialog } from "./ConfirmDialog";
import { detectionColor } from "./constants/detectionTypes";

// Polls a live camera's snapshot proxy and returns the latest frame as an
// object URL, or null for a non-live camera. Object URLs are revoked as they're
// replaced and on unmount, so nothing leaks. A failed poll (camera briefly
// unreachable) keeps the previous frame rather than flashing black.
// The gap AFTER each fetch completes (the loop is self-pacing), so the real
// frame rate is ~fetch(104ms) + intervalMs. At 40ms that's ~7 fps — near the
// camera's ~104ms/frame ceiling, about as smooth as JPEG polling can get. It
// can't go faster than the camera serves frames no matter how low this is, and
// near-continuous polling keeps a dev-server thread and the camera busy, so this
// is the practical floor rather than 0.
// The newest frame of each camera, kept across mounts. Overview and Feeds each
// mount their own tile, so without this every tab switch started from nothing
// and showed "Camera offline" until the first fetch landed -- which reads as the
// camera dropping out when it never did. The cached frame is replaced (and
// revoked) by the next one; it is never revoked on unmount.
const lastFrames = new Map();

function useLiveSnapshot(cam, intervalMs = 40) {
  const [url, setUrl] = useState(() => lastFrames.get(cam.dbId) ?? null);
  const urlRef = useRef(lastFrames.get(cam.dbId) ?? null);

  useEffect(() => {
    if (!cam.isLive || cam.status === "offline") return undefined;
    let cancelled = false;
    let timer = null;
    const controller = new AbortController();

    // Self-pacing loop: the next fetch is scheduled only AFTER the current one
    // finishes, so a slow or stalled frame delays the feed instead of stacking
    // overlapping requests on the dev server.
    const tick = async () => {
      // Hidden tab: nobody is looking, so skip the fetch and check again later.
      if (document.hidden) {
        if (!cancelled) timer = setTimeout(tick, 1000);
        return;
      }
      try {
        const next = await getCameraSnapshotUrl(cam.dbId, controller.signal);
        if (cancelled) { URL.revokeObjectURL(next); return; }
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = next;
        lastFrames.set(cam.dbId, next);
        setUrl(next);
      } catch {
        /* keep the last good frame */
      }
      if (!cancelled) timer = setTimeout(tick, intervalMs);
    };

    tick();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
      // urlRef's frame stays: it is in lastFrames for the next mount to show.
    };
  }, [cam.dbId, cam.isLive, cam.status, intervalMs]);

  return url;
}

// TEMPORARY (promo footage): look-alike tiles that fill the 4x4 wall beside the
// one real camera. Front-end only -- nothing here exists in the database, and
// CLAUDE.md says LookOut is a single-camera system. Delete this block, the
// `withPromoTiles` call below and the 4x4 default when filming is done.
const PROMO_TILES = [
  ["DS-2CD2143G2-I", "MC Enriquez Drive"], ["DS-2CD2347G2-LU", "Don Alfaro Street"],
  ["DS-2CD2T47G2-L", "Estrada Street"], ["DS-2CD1027G2-LUF", "R.T. Lim Boulevard"],
  ["DS-2CD2087G2-LU", "Pilar Street"], ["DS-2CD2643G2-IZS", "Mayor Jaldon Street"],
  ["DS-2CD2T87G2-L", "Mabini Street"], ["DS-2CD2047G2-LU", "Rizal Street"],
  ["DS-2CD1043G2-LIU", "Gen. Alvarez Street"], ["DS-2CD2183G2-IU", "Magay Road"],
  ["DS-2CD2386G2-IU", "Tetuan Public Market"], ["DS-2CD2T85G1-I5", "Zone IV Road"],
  ["DS-2CD2023G2-I", "Barangay Hall Street"], ["DS-2CD2546G2-IZS", "Sta. Maria Street"],
  ["DS-2CD2163G2-IU", "Tetuan Elementary School Road"],
].map(([model, street], i) => ({
  id: `CAM-TTN-${String(i + 2).padStart(2, "0")}`,
  dbId: null, name: `Hikvision ${model}`, zone: "",
  address: street, status: "online", imageUrl: null, isLive: false, promo: true,
}));
// Display-only: the real code (CAM-SMOKE-01) stays in the database and in every
// detector command; only the label drawn on the tile changes.
const promoCode = (code) => (code === "CAM-SMOKE-01" ? "CAM-TTN-01" : code);
// Looping stand-in footage for the real camera's tile. Drop the file at
// lookout/public/promo/cam-ttn-01.mp4 (H.264 so every browser plays it). Absent or
// unplayable => the tile quietly falls back to its normal feed.
const PROMO_VIDEO = { "CAM-SMOKE-01": "/promo/cam-ttn-01.mp4" };
// The stand-in clip behaves like a live feed: it runs on one wall clock, so
// leaving the page, changing layout or expanding a tile and coming back picks it
// up where it would be by now instead of starting over.
// Kept in sessionStorage so a reload doesn't restart it; api.js clearAuth()
// removes it, so signing out does.
function promoClockStart() {
  try {
    const saved = Number(sessionStorage.getItem("lookout:promo-clock"));
    if (saved) return saved;
    const now = Date.now();
    sessionStorage.setItem("lookout:promo-clock", String(now));
    return now;
  } catch { return 0; }
}
function PromoVideo({ src, className, style, onError, coverWhenWide = false }) {
  const ref = useRef(null);
  // In a narrow or tall box a left-anchored "cover" shows only a thin slice of
  // the picture, so below 1.3:1 the whole frame is shown (letterboxed) instead.
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const box = ref.current?.parentElement;
    if (!coverWhenWide || !box || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => setWide(box.clientWidth / Math.max(1, box.clientHeight) >= 1.3));
    ro.observe(box);
    return () => ro.disconnect();
  }, [coverWhenWide]);
  const sync = () => {
    const v = ref.current;
    if (!v || !v.duration) return;
    v.currentTime = ((Date.now() - promoClockStart()) / 1000) % v.duration;
    v.play().catch(() => {});
  };
  const fit = coverWhenWide && !wide
    ? { objectFit: "contain", objectPosition: "center", transform: "none" }
    : null;
  return (
    <video ref={ref} src={src} autoPlay loop muted playsInline preload="auto"
      onLoadedMetadata={sync} onError={onError} className={className} style={{ ...style, ...fit }} />
  );
}

const withPromoTiles = (slots) => {
  let k = 0;
  return slots.map((c) => c ?? PROMO_TILES[k++] ?? null);
};

// Survives switching tabs (the page unmounts) but not a reload, so it is still
// a per-visit choice. TEMPORARY (promo): starts at 2x2; the real default is 1x1.
let rememberedLayout = "2x2";

// NVR-style wall layouts. `cols` = grid columns; `tiles` = slots shown;
// `hero` (optional) = span of the first tile, in cells, for the "1 + N" walls
// (which are square grids, so the hero spans hero×hero and the rest fill around it).
const LAYOUTS = [
  { key: "1x1", label: "1 × 1", tiles: 1, cols: 1 },
  { key: "1+1", label: "1 + 1", tiles: 2, cols: 2 },
  { key: "2x2", label: "2 × 2", tiles: 4, cols: 2 },
  { key: "1+5", label: "1 + 5", tiles: 6, cols: 3, hero: 2 },
  { key: "1+7", label: "1 + 7", tiles: 8, cols: 4, hero: 3 },
  { key: "3x3", label: "3 × 3", tiles: 9, cols: 3 },
  { key: "4x4", label: "4 × 4", tiles: 16, cols: 4 },
];

function mapCamera(raw) {
  return {
    id: raw.code,
    dbId: raw.id,          // numeric pk, for the snapshot endpoint
    name: raw.name,
    zone: raw.zone,
    address: raw.address || "",
    status: raw.status,
    imageUrl: raw.image_url,
    isLive: raw.is_live,   // poll the snapshot proxy instead of the static image
    // Obstruction-zone config, passed through as-is for the edge editor.
    edges: raw.edges,
    edges_width: raw.edges_width,
    edges_height: raw.edges_height,
    obstruction_pct: raw.obstruction_pct,
    obstruction_minutes: raw.obstruction_minutes,
  };
}

function mapDetectionJob(raw) {
  return {
    id: raw.id,
    violationType: raw.violation_type,
    sourceFilename: raw.source_filename,
    status: raw.status,
    startedAt: raw.started_at,
    finishedAt: raw.finished_at,
    error: raw.error,
    // True for a job running against a live camera's stream_url — it has no
    // EOF of its own, so it only ever leaves "running" via Stop or a crash.
    isLive: raw.is_live,
    cameraCode: raw.camera_code,
  };
}

function elapsedLabel(startedAt) {
  const secs = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
  const m = Math.floor(secs / 60), s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

const JOB_STATUS_CONFIG = {
  running: { icon: Loader2, color: "#f59e0b", spin: true, label: "Running" },
  done: { icon: CheckCircle2, color: "#10b981", spin: false, label: "Done" },
  failed: { icon: AlertTriangle, color: "#ef4444", spin: false, label: "Failed" },
  cancelled: { icon: Ban, color: "#6b7280", spin: false, label: "Cancelled" },
};

// How long a finished job stays in the floating panel after a fresh poll
// picks it up (e.g. the page was reloaded moments after it finished) — a
// safety net around the auto-dismiss timer below, not the primary mechanism.
const RECENT_JOB_MS = 60_000;
// A "done" card closes itself this long after finishing, instead of sitting
// there until manually dismissed. Failed jobs are left for the admin to read
// and close themselves — their error detail is worth deliberately dismissing.
const AUTO_DISMISS_DONE_MS = 6_000;

// Floating status panel for admin-launched test-detection jobs (see
// UploadDetectionModal). Only shows jobs that are still running or finished
// recently — otherwise every job from a session's history piles up here on
// every page refresh. Dismissing a card (manually, or automatically once a
// "done" card ages out) only hides it from this panel — the job row and any
// alerts it produced are untouched, and remain visible in the full history
// (DetectionJobHistoryModal).
function DetectionJobsPanel({ jobs, onDismiss, onCancel }) {
  // The current time, sampled only from the ticking effect below — never
  // read directly during render (Date.now() there would make render impure).
  const [now, setNow] = useState(() => Date.now());

  const visible = jobs.filter((j) => {
    if (j.status === "running" || !j.finishedAt) return true;
    return now - new Date(j.finishedAt).getTime() < RECENT_JOB_MS;
  });
  const hasRunning = visible.some((j) => j.status === "running");
  const hasFinished = visible.some((j) => j.status !== "running");

  // Ticks once a second whenever there's a running job's elapsed time to
  // update, or a finished job that still needs to age out of `visible` /
  // reach its auto-dismiss time — both of those are time-based, not
  // triggered by new poll data, so nothing else would re-render this.
  useEffect(() => {
    if (!hasRunning && !hasFinished) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasRunning, hasFinished]);

  // Auto-dismiss "done" (and self-cancelled) cards a few seconds after they
  // finish. Recomputed from each job's real finishedAt every time this runs
  // (on every jobs change, e.g. each 4s poll), so it stays correct across
  // re-renders rather than restarting the countdown.
  useEffect(() => {
    const timers = jobs
      .filter((j) => (j.status === "done" || j.status === "cancelled") && j.finishedAt)
      .map((j) => {
        const remaining = AUTO_DISMISS_DONE_MS - (Date.now() - new Date(j.finishedAt).getTime());
        return setTimeout(() => onDismiss(j.id), Math.max(0, remaining));
      });
    return () => timers.forEach(clearTimeout);
  }, [jobs, onDismiss]);

  if (visible.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-5 z-40 flex flex-col gap-2 w-72">
      {visible.map((job) => {
        const cfg = JOB_STATUS_CONFIG[job.status] ?? JOB_STATUS_CONFIG.running;
        const Icon = cfg.icon;
        return (
          <div key={job.id} className="rounded-xl shadow-xl px-3.5 py-3"
            style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
            <div className="flex items-start gap-2.5">
              {/* While running, the spinner carries the detector's colour (Green =
                  waste, Pink = merged...) in place of its name; a finished job
                  keeps its status colour. */}
              <Icon size={15} className={cfg.spin ? "animate-spin" : ""}
                style={{ color: cfg.spin ? detectionColor(job.violationType) : cfg.color, flexShrink: 0, marginTop: 1 }} />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-semibold capitalize" style={{ color: "var(--foreground)" }}>
                    Test
                  </span>
                  {job.status === "running" && onCancel ? (
                    <button onClick={() => onCancel(job.id)} className="flex-shrink-0"
                      title={job.isLive ? "Stop this live detection run" : "Cancel this detection job"}
                      style={{ color: "#ef4444" }}>
                      <Ban size={13} />
                    </button>
                  ) : (
                    <button onClick={() => onDismiss(job.id)} className="flex-shrink-0"
                      style={{ color: "var(--muted-foreground)" }}>
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div className="text-[12px] truncate" style={{ color: "var(--muted-foreground)" }} title={job.sourceFilename}>
                  {job.sourceFilename}
                </div>
                <div className="text-[12px] mt-1" style={{ color: cfg.color, fontFamily: "'DM Mono', monospace" }}>
                  {cfg.label}{job.status === "running" ? ` · ${elapsedLabel(job.startedAt)}` : ""}
                </div>
                {job.status === "failed" && job.error && (
                  <div className="text-[12px] mt-1 line-clamp-3" style={{ color: "var(--muted-foreground)" }}>
                    {job.error.slice(0, 200)}
                  </div>
                )}
                {job.status === "done" && (
                  <div className="text-[12px] mt-1" style={{ color: "var(--muted-foreground)" }}>
                    Check the Violations tab for new alerts.
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Tiny visual preview of a layout, drawn from its own spec (used in the menu).
function LayoutIcon({ layout }) {
  return (
    <div
      style={{
        display: "grid",
        width: 18,
        height: 18,
        gap: 1.5,
        gridTemplateColumns: `repeat(${layout.cols}, 1fr)`,
        ...(layout.hero ? { gridTemplateRows: `repeat(${layout.cols}, 1fr)` } : {}),
      }}
    >
      {Array.from({ length: layout.tiles }).map((_, i) => (
        <span
          key={i}
          style={{
            background: "currentColor",
            borderRadius: 1,
            ...(layout.hero && i === 0
              ? { gridColumn: `span ${layout.hero}`, gridRow: `span ${layout.hero}` }
              : {}),
          }}
        />
      ))}
    </div>
  );
}

function EmptyTile({ fill }) {
  return (
    <div
      className={`rounded-xl overflow-hidden flex flex-col items-center justify-center ${fill ? "h-full" : "aspect-video"}`}
      style={{ border: "1px dashed var(--border)", background: "rgba(0,0,0,0.35)" }}
    >
      <WifiOff size={16} style={{ color: "var(--muted-foreground)" }} />
      <span
        className="text-[11px] mt-1"
        style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace" }}
      >
        NO CAMERA
      </span>
    </div>
  );
}

function CameraTile({ cam, alert, isSelected, onSelect, onExpand, fill, quiet }) {
  const liveUrl = useLiveSnapshot(cam, 1000);
  const [videoFailed, setVideoFailed] = useState(false);
  return (
    <div
      onClick={onSelect}
      className={`rounded-xl overflow-hidden cursor-pointer group transition-all duration-200 flex flex-col ${fill ? "h-full" : ""}`}
      style={{
        border: `1px solid ${
          alert ? "rgba(239,68,68,0.3)" : isSelected ? "rgba(245,158,11,0.4)" : "var(--border)"
        }`,
        background: "var(--card)",
      }}
    >
      {/* Feed image — live snapshot for CCTV cameras, static image otherwise */}
      <div className={`relative w-full overflow-hidden bg-black ${fill ? "flex-1 min-h-0" : "aspect-video"}`}>
        <FeedImage
          src={liveUrl || cam.imageUrl}
          alt={`${cam.name} feed`}
          offline={cam.status === "offline"}
          connecting={cam.isLive}
          className="w-full h-full object-cover transition-all duration-300"
        />
        {PROMO_VIDEO[cam.id] && !videoFailed && (
          <PromoVideo
            src={PROMO_VIDEO[cam.id]}
            coverWhenWide
            onError={() => setVideoFailed(true)}
            className="absolute inset-0 w-full h-full object-cover"
            style={{ objectPosition: "left top" }} // keep the clip's burned-in date/camera name in frame
          />
        )}

        {/* LIVE badge for a streaming camera */}
        {!quiet && cam.isLive && cam.status !== "offline" && (
          <div className="absolute top-2 right-2 flex items-center gap-1 px-1.5 py-0.5 rounded text-[12px] font-semibold"
            style={{ background: "rgba(239,68,68,0.85)", color: "#fff" }}>
            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
            LIVE
          </div>
        )}

        {/* Scanline */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundImage:
              "repeating-linear-gradient(0deg, transparent, transparent 3px, rgba(0,0,0,0.06) 3px, rgba(0,0,0,0.06) 4px)",
          }}
        />

        {/* Top-left badges */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5">
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[12px] font-medium"
            style={{ background: "rgba(0,0,0,0.65)", color: "#cbd5e1", backdropFilter: "blur(4px)", fontFamily: "'DM Mono', monospace" }}
          >
            {promoCode(cam.id)}
          </div>
          {cam.status === "online" && !cam.promo && !quiet && (
            <div className="flex items-center gap-1 px-1.5 py-0.5 rounded" style={{ background: "rgba(239,68,68,0.85)" }}>
              <span className="w-1 h-1 rounded-full bg-white animate-pulse" />
              <span className="text-[11px] font-semibold" style={{ color: "#fff", fontFamily: "'DM Mono', monospace" }}>LIVE</span>
            </div>
          )}
        </div>

        {/* Expand to fullscreen */}
        <button
          type="button"
          title="Expand"
          onClick={(e) => { e.stopPropagation(); onExpand?.(cam); }}
          className="absolute bottom-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded cursor-pointer hover:scale-110"
          style={{ background: "rgba(0,0,0,0.6)", border: "none" }}
        >
          <Maximize2 size={12} style={{ color: "#fff" }} />
        </button>

        {/* Offline */}
        {cam.status === "offline" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
            <WifiOff size={18} style={{ color: "#ef4444" }} />
            <span className="text-[12px] font-medium" style={{ color: "#ef4444", fontFamily: "'DM Mono', monospace" }}>
              NO SIGNAL
            </span>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="px-3 py-2 flex items-center justify-between shrink-0">
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-white leading-none truncate">
            {cam.name}
            {cam.address && (
              <span className="font-normal" style={{ color: "var(--muted-foreground)" }}> · {cam.address}</span>
            )}
          </div>
          <div className="text-[12px] mt-0.5 truncate" style={{ color: "var(--muted-foreground)" }}>{cam.zone}</div>
        </div>
        <div className="text-right shrink-0 ml-2">
          <div
            className="text-[12px] font-medium"
            style={{
              color: cam.status === "online" ? "#10b981" : cam.status === "degraded" ? "#f59e0b" : "#ef4444",
              fontFamily: "'DM Mono', monospace",
            }}
          >
            {cam.promo || quiet ? "" : cam.status}
          </div>
        </div>
      </div>
    </div>
  );
}

// Fullscreen overlay for a single camera — a large live view with its own
// snapshot poll. Closes on the X, on backdrop click, or Escape.
function ExpandedCamera({ cam, alert, onClose, isAdmin, onCameraUpdated }) {
  const liveUrl = useLiveSnapshot(cam);
  const [showEdgeEditor, setShowEdgeEditor] = useState(false);
  const [showStreamModal, setShowStreamModal] = useState(false);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ background: "rgba(0,0,0,0.85)" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full rounded-xl overflow-hidden"
        // The 16:9 video plus the ~64px footer must fit the window height, or
        // the footer (Stream / Edge Zones) is pushed off-screen and the page
        // needs F11 to be usable. Cap the width so height = width * 9/16 + footer
        // never exceeds the viewport minus the overlay padding.
        style={{ width: "min(95vw, 1600px, calc((100vh - 3rem - 64px) * 16 / 9))", border: "1px solid var(--border)", background: "#000" }}
      >
        <div className="relative w-full bg-black" style={{ aspectRatio: "16 / 9" }}>
          <FeedImage
            src={liveUrl || cam.imageUrl}
            alt={`${cam.name} feed`}
            offline={cam.status === "offline"}
            connecting={cam.isLive}
            className="w-full h-full object-contain"
            iconSize={34}
          />
          {PROMO_VIDEO[cam.id] && (
            <PromoVideo src={PROMO_VIDEO[cam.id]}
              className="absolute inset-0 w-full h-full object-contain bg-black" />
          )}
          {cam.isLive && cam.status !== "offline" && (
            <div className="absolute top-3 left-3 flex items-center gap-1.5 px-2 py-1 rounded text-xs font-semibold"
              style={{ background: "rgba(239,68,68,0.85)", color: "#fff" }}>
              <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
              LIVE
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Close (Esc)"
            className="absolute top-3 right-3 p-2 rounded-lg cursor-pointer hover:scale-110 transition-transform"
            style={{ background: "rgba(0,0,0,0.6)", border: "none" }}
          >
            <X size={18} style={{ color: "#fff" }} />
          </button>
        </div>
        <div className="flex items-center justify-between px-4 py-3"
          style={{ background: "var(--card)", borderTop: "1px solid var(--border)" }}>
          <div>
            <div className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>
              {cam.name}
              {cam.address && (
                <span className="font-normal" style={{ color: "var(--muted-foreground)" }}> · {cam.address}</span>
              )}
            </div>
            <div className="text-[13px]" style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace" }}>
              {promoCode(cam.id)} · {cam.zone || "—"} · {cam.status}
            </div>
          </div>
          <div className="flex items-center gap-3">
            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowStreamModal(true)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium"
                style={{ background: "var(--secondary)", color: "var(--foreground)", border: "1px solid var(--border)" }}
              >
                <Link2 size={12} /> Stream
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowEdgeEditor(true)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium"
                style={{ background: "var(--secondary)", color: "var(--foreground)", border: "1px solid var(--border)" }}
              >
                <Shapes size={12} /> Edge Zones
              </button>
            )}
          </div>
        </div>
      </div>
    </div>

    {showEdgeEditor && (
      <EdgeEditorModal
        camera={cam}
        promoVideoSrc={PROMO_VIDEO[cam.id]} // TEMPORARY (promo): trace zones over a frame of the stand-in clip
        onClose={() => setShowEdgeEditor(false)}
        onSaved={(updated) => onCameraUpdated?.(updated)}
      />
    )}

    {showStreamModal && (
      <CameraStreamModal
        camera={cam}
        onClose={() => setShowStreamModal(false)}
        onSaved={(updated) => onCameraUpdated?.(updated)}
      />
    )}
    </>
  );
}

// The camera picture. When the stream / snapshot fails (or the camera is marked offline) a clean
// "Camera offline" panel replaces the browser's broken-image icon and alt text. The <img> stays
// mounted (hidden) while failed, so the snapshot polling that keeps updating `src` also brings
// the picture back by itself when the camera returns.
// `connecting` is a live camera we have no frame from YET: a neutral dark panel,
// not "offline" -- that word is only for a camera known (or seen) to be down.
function FeedImage({ src, alt, offline, connecting = false, className, iconSize = 22 }) {
  const [failed, setFailed] = useState(false);
  const waiting = !src && connecting && !offline;
  const down = offline || failed || (!src && !waiting);
  return (
    <>
      {src ? (
        <img
          src={src}
          alt={alt}
          className={className}
          style={{ display: down ? "none" : undefined }}
          onError={() => setFailed(true)}
          onLoad={() => setFailed(false)}
        />
      ) : null}
      {waiting && <div className="w-full h-full" style={{ background: "#0b0f14" }} />}
      {down && (
        <div className="w-full h-full flex flex-col items-center justify-center gap-1.5"
          style={{ background: "#0b0f14", color: "#64748b" }}>
          <WifiOff size={iconSize} />
          <span className="text-[13px] font-medium">Camera offline</span>
        </div>
      )}
    </>
  );
}

export function CameraGrid({ compact = false, isAdmin: isAdminRole = false, jumpToTimestamp = null, openRecordingsTick = 0, onRecordingsOpened = null }) {
  // Upload Video and History are testing tools: admin only AND switched on in Settings -> System.
  const testingTools = useTestingTools(isAdminRole);
  const isAdmin = isAdminRole;
  const [expanded, setExpanded] = useState(null);
  const [selected, setSelected] = useState(null);
  const [allCameras, setAllCameras] = useState([]);
  const [alerts, setAlerts] = useState([]);
  // Always opens 1x1. Switching layout is a per-visit choice and is deliberately
  // not persisted, so leaving the tab or logging out resets it.
  const [layoutKey, setLayoutKey] = useState(rememberedLayout); // TEMPORARY (promo): default 2x2, remembered while the app is open
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const [showUpload, setShowUpload] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showRecordings, setShowRecordings] = useState(false);
  const [recordingsJumpTo, setRecordingsJumpTo] = useState(null);
  const [detectionJobs, setDetectionJobs] = useState([]);

  // Open recordings with the timestamp (or just open it) when signalled from
  // admin_dashboard. openRecordingsTick increments on every event so this
  // fires even when jumpToTimestamp is null (no specific time to seek to).
  useEffect(() => {
    if (!openRecordingsTick) return;
    setRecordingsJumpTo(jumpToTimestamp);
    setShowRecordings(true);
    onRecordingsOpened?.();
  }, [openRecordingsTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const [dismissedJobIds, setDismissedJobIds] = useState(() => new Set());

  useEffect(() => {
    const refresh = () => {
      getCameras()
        .then((res) => {
          // Live CCTV cameras lead the wall so a real feed is always visible in
          // the first tiles, ahead of any seeded demo cameras; order is stable
          // within each group.
          const mapped = (res.results ?? res).map(mapCamera);
          mapped.sort((a, b) => (b.isLive ? 1 : 0) - (a.isLive ? 1 : 0));
          setAllCameras(mapped);
        })
        .catch(() => {});
      getAlerts({ ongoing: 1 }).then((res) => setAlerts(res.results ?? res)).catch(() => {});
    };
    refresh();
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, []);

  // Admin-only test-detection jobs (see UploadDetectionModal) — same 4s
  // polling cadence as everything else on this page. Not polled for
  // non-admins, since the endpoint is admin-gated server-side too.
  useEffect(() => {
    if (!isAdmin) return undefined;
    const refresh = () => {
      getDetectionJobs()
        .then((res) => setDetectionJobs((res.results ?? res).map(mapDetectionJob)))
        .catch(() => {});
    };
    refresh();
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, [isAdmin]);

  // Stops a running job's subprocess server-side (see DetectionJobViewSet.cancel)
  // — e.g. the wrong video got uploaded and there's no other way to stop it.
  // Applies the server's response immediately instead of waiting up to 4s for
  // the next poll, so the card/row updates right away.
  // Why a cancel could not be stopped, when the refresh above shows it is in
  // fact still running. A dialog rather than window.alert: that one freezes
  // the tab, and the tab is what polls for violations.
  const [notice, setNotice] = useState(null);

  const handleCancelJob = (id) => {
    cancelDetectionJob(id)
      .then((updated) => {
        const mapped = mapDetectionJob(updated);
        setDetectionJobs((prev) => prev.map((j) => (j.id === id ? mapped : j)));
      })
      .catch((err) => {
        // Most likely it already finished on its own a moment before the
        // click landed — refresh so the row/card reflects its real status
        // instead of looking stuck, and only bother the admin if that
        // wasn't it.
        getDetectionJobs()
          .then((res) => setDetectionJobs((res.results ?? res).map(mapDetectionJob)))
          .catch(() => {});
        setNotice(err.message || "unknown error");
      });
  };

  // Close the layout menu when clicking outside it.
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [menuOpen]);

  const getAlert = (cameraId) =>
    alerts.find((a) => a.camera === cameraId && (a.status === "active" || a.status === "dispatched"));

  // Merges a saved edge-zone update back into the grid's own camera list, so
  // it reflects immediately without waiting for the next 4s poll.
  const handleCameraUpdated = (raw) => {
    const mapped = mapCamera(raw);
    setAllCameras((prev) => prev.map((c) => (c.dbId === mapped.dbId ? mapped : c)));
    setExpanded((prev) => (prev && prev.dbId === mapped.dbId ? mapped : prev));
  };

  const selectLayout = (key) => {
    rememberedLayout = key;
    setLayoutKey(key);
    setMenuOpen(false);
  };

  // Compact (dashboard overview) shows the single camera at full card width.
  if (compact) {
    return (
      <div className="relative h-full" style={{ minHeight: 220 }}>
      <div className="absolute inset-0 grid gap-3 grid-cols-1" style={{ gridTemplateRows: "minmax(0, 1fr)" }}>
        {allCameras.length === 0 && <EmptyTile fill />}
        {allCameras.slice(0, 1).map((cam) => (
          <CameraTile
            key={cam.id}
            cam={cam}
            quiet // TEMPORARY (promo): no LIVE / online badges on the Overview tile
            fill // the Overview tile grows with the panel instead of sitting at 16:9
            alert={getAlert(cam.id)}
            isSelected={selected === cam.id}
            onSelect={() => setSelected(selected === cam.id ? null : cam.id)}
            onExpand={setExpanded}
          />
        ))}
        {expanded && (
          <ExpandedCamera cam={expanded} alert={getAlert(expanded.id)} onClose={() => setExpanded(null)}
            isAdmin={isAdmin} onCameraUpdated={handleCameraUpdated} />
        )}
      </div>
      </div>
    );
  }

  const layout = LAYOUTS.find((l) => l.key === layoutKey) ?? LAYOUTS[2];
  const slots = withPromoTiles(Array.from({ length: layout.tiles }, (_, i) => allCameras[i] ?? null)); // TEMPORARY promo
  const activeCount = allCameras.length;

  return (
    <div>
      {/* Toolbar with the layout switcher */}
      <div className="flex items-center justify-between mb-3">
        <div className="text-[13px]" style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace" }}>
          {activeCount} camera{activeCount === 1 ? "" : "s"} · showing {Math.min(activeCount, layout.tiles)}/{layout.tiles}
        </div>

        <div className="flex items-center gap-2">
          {/* The continuous tape, beside the layout switcher rather than under
              testing tools: looking back at what the camera saw is ordinary
              operation for the desk, not a test harness. */}
          <div className="relative" ref={menuRef}>
          <button
            onClick={() => setMenuOpen((o) => !o)}
            className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[14px] transition-colors"
            style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--foreground)" }}
          >
            <LayoutGrid size={14} />
            <span style={{ fontFamily: "'DM Mono', monospace" }}>{layout.label}</span>
          </button>

          {menuOpen && (
            <div
              className="absolute right-0 mt-1 py-1 rounded-lg z-20 shadow-xl"
              style={{ border: "1px solid var(--border)", background: "var(--card)", minWidth: 160 }}
            >
              {LAYOUTS.map((l) => {
                const isActive = l.key === layoutKey;
                return (
                  <button
                    key={l.key}
                    onClick={() => selectLayout(l.key)}
                    className="w-full flex items-center gap-3 px-3 py-1.5 text-[14px] transition-colors hover:opacity-80"
                    style={{ color: isActive ? "#f59e0b" : "var(--foreground)", background: isActive ? "rgba(245,158,11,0.08)" : "transparent" }}
                  >
                    <LayoutIcon layout={l} />
                    <span className="flex-1 text-left" style={{ fontFamily: "'DM Mono', monospace" }}>{l.label}</span>
                    {isActive && <Check size={13} />}
                  </button>
                );
              })}
            </div>
          )}
          </div>
        </div>
      </div>

      {/* The wall */}
      <div
        style={{
          display: "grid",
          gap: "0.75rem",
          gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`,
          ...(layout.hero
            ? { gridTemplateRows: `repeat(${layout.cols}, minmax(0, 1fr))`, aspectRatio: "16 / 9" }
            : {}),
        }}
      >
        {slots.map((cam, i) => {
          const heroStyle =
            layout.hero && i === 0 ? { gridColumn: `span ${layout.hero}`, gridRow: `span ${layout.hero}` } : {};
          return (
            <div key={cam ? cam.id : `empty-${i}`} style={heroStyle} className={layout.hero ? "min-h-0" : ""}>
              {cam ? (
                <CameraTile
                  cam={cam}
                  alert={getAlert(cam.id)}
                  isSelected={selected === cam.id}
                  onSelect={() => setSelected(selected === cam.id ? null : cam.id)}
                  onExpand={cam.promo ? undefined : setExpanded}
                  quiet // TEMPORARY (promo)
                  fill={!!layout.hero}
                />
              ) : (
                <EmptyTile fill={!!layout.hero} />
              )}
            </div>
          );
        })}
      </div>

      {isAdmin && (
        <LiveMonitor
          actions={testingTools ? (
            <>
              <button
                onClick={() => setShowUpload(true)}
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[14px] transition-colors"
                style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--foreground)" }}
              >
                <Upload size={14} />
                <span>Upload Video</span>
              </button>
              <button
                onClick={() => setShowHistory(true)}
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[14px] transition-colors"
                style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--foreground)" }}
              >
                <History size={14} />
                <span>History</span>
              </button>
            </>
          ) : null}
        />
      )}

      {expanded && (
        <ExpandedCamera cam={expanded} alert={getAlert(expanded.id)} onClose={() => setExpanded(null)}
          isAdmin={isAdmin} onCameraUpdated={handleCameraUpdated} />
      )}

      {testingTools && showUpload && (
        <UploadDetectionModal
          onClose={() => setShowUpload(false)}
          onJobStarted={(job) => setDetectionJobs((prev) => [mapDetectionJob(job), ...prev])}
        />
      )}

      {showRecordings && <RecordingsModal onClose={() => { setShowRecordings(false); setRecordingsJumpTo(null); }} jumpTo={recordingsJumpTo} />}

      {testingTools && showHistory && (
        <DetectionJobHistoryModal jobs={detectionJobs} onClose={() => setShowHistory(false)} onCancel={handleCancelJob} />
      )}

      {isAdmin && (
        <DetectionJobsPanel
          jobs={detectionJobs.filter((j) => !dismissedJobIds.has(j.id))}
          onDismiss={(id) => setDismissedJobIds((prev) => new Set(prev).add(id))}
          onCancel={handleCancelJob}
        />
      )}

      <NoticeDialog
        open={!!notice}
        title="Could not cancel that run"
        body={notice}
        onClose={() => setNotice(null)}
      />
    </div>
  );
}
