import { useEffect, useState } from "react";
import { Save, RotateCcw, Car, Cigarette, Siren, Beer, Trash2, AlertTriangle, Loader2, SlidersHorizontal, User, Play, Square, Film } from "lucide-react";
import { getSettings, saveSettings, getMonitor, startMonitor, stopMonitor } from "./api";
import { readTestingTools, writeTestingTools } from "./useTestingTools";
import { readAlertSound, writeAlertSound } from "./alertSound";
import { NoticeDialog } from "./ConfirmDialog";
import { SettingsSlider as Slider } from "./components/settings/SettingsSlider";
import { AccountPage } from "./AccountPage";

// Settings. One form for the whole page and ONE save button (top right). Every panel is two
// columns on a wide screen: "Detection" on the left, "Timings" on the right; they stack on a
// narrow one. Each card has its own "Reset to default", which puts that card's fields back to
// their default values in the form (nothing is saved until "Save changes").
//
// Wording is for barangay staff: plain language, no jargon, no scoring terms.

const sections = [
  { id: "parking", label: "Parking", icon: Car,    color: "#f97316" },
  { id: "smoking", label: "Smoking", icon: Cigarette, color: "#6b8cae" },
  { id: "thief",   label: "Weapon",   icon: Siren,  color: "#dc2626" },
  { id: "drinking", label: "Drinking", icon: Beer, color: "#8b5cf6" },
  { id: "disposal", label: "Waste", icon: Trash2, color: "#22c55e" },
  { id: "system", label: "System", icon: SlidersHorizontal, color: "#3b82f6" },
  // Your own account, not the barangay's. Last, under a rule, because it is
  // the one section here that is about YOU rather than about the system --
  // and the only one every role may open.
  { id: "account", label: "My Account", icon: User, color: "#0ea5e9" },
];

// Defaults for fields the server does not publish a default for. Timings come from the server
// (`spec_defaults`) so the page and the detectors can never disagree about them.
const STATIC_DEFAULTS = {
  parking_enabled: true, parking_confidence: 35, parking_dwell: 60, parking_move_tolerance: 40,
  parking_flagged_vehicle_enabled: true,
  smoking_enabled: true, smoking_confidence: 30,
  thief_enabled: true, thief_confidence: 30,
  drinking_enabled: true, drinking_confidence: 35,
  drinking_mouth_proximity: 3.0, drinking_cooldown_center_dist: 1.5,
  disposal_enabled: true, disposal_confidence: 15, disposal_static_seconds: 12, disposal_cooldown: 120,
  disposal_cooldown_dist: 30, disposal_min_area: 0.08, disposal_max_area: 8,
  disposal_ignore_movers: true,
  disposal_warmup_seconds: 5, disposal_recheck_seconds: 10,
  disposal_recheck_enabled: true,
  disposal_presence_recheck_seconds: 15, disposal_presence_recheck_enabled: true,
  disposal_owner_radius: 80, disposal_owner_away_seconds: 3,
  disposal_owner_max_hold: 3,
  disposal_object_crop_enabled: true,
  evidence_retention_days: 30, evidence_auto_purge: false, dispatcher_blur_toggle: false, show_testing_tools: false, auto_start_detection: false,
  far_mode: true,
  recording_enabled: true, recording_mode: "clip", recording_segment_minutes: 10,
  recording_retention_days: 30, recording_max_gb: 50, recording_timestamp: true,
  vlm_enabled: true, vlm_model: "qwen3-vl:2b-instruct", vlm_model_holdup: "qwen3-vl:4b-instruct", vlm_frames: 8,
};

const FIELD_KEYS = [
  ...Object.keys(STATIC_DEFAULTS),
  "object_confirm_seconds", "cue_hold_seconds", "monitoring_min_seconds", "drinking_group_duration", "drinking_min_group", "drinking_start", "drinking_end",
  "smoking_puff_count", "smoking_puff_window_minutes", "holdup_loiter_seconds", "holdup_near_person_heights",
  "disposal_collection_enabled", "disposal_collection_start", "disposal_collection_end", "disposal_collection_days",
];

const hhmm = (t) => (t ? String(t).slice(0, 5) : t);

function fromApi(s) {
  const f = {};
  FIELD_KEYS.forEach((k) => { f[k] = s[k]; });
  f.drinking_start = hhmm(f.drinking_start);
  f.drinking_end = hhmm(f.drinking_end);
  f.disposal_collection_start = hhmm(f.disposal_collection_start);
  f.disposal_collection_end = hhmm(f.disposal_collection_end);
  return f;
}

function defaultsFrom(s) {
  const d = { ...STATIC_DEFAULTS, ...(s?.spec_defaults ?? {}) };
  d.drinking_start = hhmm(d.drinking_start);
  d.drinking_end = hhmm(d.drinking_end);
  d.disposal_collection_start = hhmm(d.disposal_collection_start);
  d.disposal_collection_end = hhmm(d.disposal_collection_end);
  return d;
}

// ── Plain-language durations: "25 sec", "10 min", "2.5 min" — never 0.4166666 ──
const trimNum = (n) => String(Math.round(n * 10) / 10);

// ── Small controls ───────────────────────────────────────────────────────────
function Toggle({ label, desc, value, onChange }) {
  return (
    <div className="flex items-center justify-between py-2.5 gap-3">
      <div>
        <div className="text-[15px] font-medium" style={{ color: "var(--foreground)" }}>{label}</div>
        {desc && <div className="text-[13px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>{desc}</div>}
      </div>
      <button
        onClick={() => onChange(!value)}
        className="relative w-9 h-5 rounded-full transition-all duration-200 flex-shrink-0"
        style={{ background: value ? "var(--primary)" : "var(--secondary)", border: "1px solid var(--border)" }}
      >
        <div
          className="absolute top-0.5 w-3.5 h-3.5 rounded-full transition-all duration-200"
          style={{ background: value ? "#ffffff" : "var(--muted-foreground)", left: value ? "calc(100% - 16px)" : "2px" }}
        />
      </button>
    </div>
  );
}

const inputStyle = { background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" };

// A labelled row: label + description on the left, the control on the right.
function Row({ label, desc, children }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[14px] font-medium" style={{ color: "var(--foreground)" }}>{label}</div>
        {desc && <div className="text-[13px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>{desc}</div>}
      </div>
      <div className="flex items-center gap-1.5 flex-shrink-0">{children}</div>
    </div>
  );
}

function Choice({ value, onChange, options }) {
  return (
    <div className="flex rounded-lg overflow-hidden" style={{ border: "1px solid var(--border)" }}>
      {options.map(([key, label]) => {
        const active = value === key;
        return (
          <button key={key} onClick={() => onChange(key)}
            className="px-2.5 py-1 text-[13px] transition-colors"
            style={{ background: active ? "var(--primary)" : "var(--card)",
                     color: active ? "#ffffff" : "var(--muted-foreground)" }}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

function NumberBox({ value, onChange, min, max, step = 1, unit, width = "w-20" }) {
  return (
    <>
      <input type="number" value={value ?? ""} min={min} max={max} step={step}
        onChange={(e) => { const n = parseFloat(e.target.value); if (!Number.isNaN(n)) onChange(n); }}
        className={`${width} px-2 py-1 rounded-lg text-[14px] outline-none`} style={inputStyle} />
      {unit && <span className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>{unit}</span>}
    </>
  );
}

// A duration the user can type in seconds or minutes. The value is held in SECONDS by the caller.
function DurationBox({ seconds, onChange, version, disabled = false }) {
  const [unit, setUnit] = useState(seconds < 60 ? "sec" : "min");
  const shown = unit === "sec" ? trimNum(seconds) : trimNum(seconds / 60);
  return (
    <>
      <input key={`${version}-${unit}`} type="number" min={0} step={unit === "sec" ? 1 : 0.5} defaultValue={shown}
        disabled={disabled}
        onChange={(e) => {
          const n = parseFloat(e.target.value);
          if (!Number.isNaN(n) && n > 0) onChange(unit === "sec" ? n : n * 60);
        }}
        className="w-20 px-2 py-1 rounded-lg text-[14px] outline-none disabled:opacity-50"
        style={inputStyle} />
      <select value={unit} onChange={(e) => setUnit(e.target.value)} disabled={disabled}
        className="px-1.5 py-1 rounded-lg text-[13px] outline-none disabled:opacity-50" style={inputStyle}>
        <option value="sec">sec</option>
        <option value="min">min</option>
      </select>
    </>
  );
}

function TimeBox({ value, onChange }) {
  return (
    <input type="time" value={value ?? ""} onChange={(e) => onChange(e.target.value)}
      className="w-36 px-2 py-1 rounded-lg text-[14px] outline-none" style={inputStyle} />
  );
}

// Weekday chips for a comma list of day numbers, Monday = 0 ... Sunday = 6 (the server's format).
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function DayPicker({ value, onChange }) {
  const on = new Set(String(value ?? "").split(",").filter((d) => d !== "").map(Number));
  const toggle = (i) => {
    const next = new Set(on);
    if (next.has(i)) next.delete(i); else next.add(i);
    onChange([...next].sort((a, b) => a - b).join(","));
  };
  return (
    <div className="flex flex-wrap gap-1.5">
      {WEEKDAYS.map((name, i) => (
        <button key={name} type="button" onClick={() => toggle(i)}
          className="px-2.5 py-1 rounded-lg text-[13px] font-medium"
          style={{
            background: on.has(i) ? "var(--primary)" : "var(--card)",
            color: on.has(i) ? "#ffffff" : "var(--muted-foreground)",
            border: "1px solid var(--border)",
          }}>
          {name}
        </button>
      ))}
    </div>
  );
}

function Card({ title, note, onReset, children }) {
  return (
    <div className="rounded-xl p-4 min-w-0" style={{ background: "var(--secondary)", border: "1px solid var(--border)" }}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <div className="text-[15px] font-semibold" style={{ color: "var(--foreground)" }}>{title}</div>
          {note && <div className="text-[13px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>{note}</div>}
        </div>
        {onReset && (
          <button onClick={onReset}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium flex-shrink-0"
            style={{ background: "var(--card)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>
            <RotateCcw size={10} /> Reset to default
          </button>
        )}
      </div>
      <div className="space-y-4">{children}</div>
    </div>
  );
}

const TIMINGS_FOOTER = "Changes are saved with each alert for record-keeping.";

function InfoBox({ color, children }) {
  return (
    <div className="rounded-xl p-4 text-[13px] leading-relaxed"
      style={{ background: `${color}0f`, border: `1px solid ${color}26`, color: "var(--muted-foreground)" }}>
      {children}
    </div>
  );
}

const TwoCols = ({ left, right, below }) => (
  <div className="space-y-4">
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">{left}{right}</div>
    {below}
  </div>
);

// ── The page ─────────────────────────────────────────────────────────────────
// `role` decides how much of this page there is. Every role reaches Settings
// now -- it is where My Account lives -- but only an admin sees the barangay's
// detection sections. For anyone else this page IS the account section: the
// rail is dropped (a one-item nav rail is noise) and the settings fetch is
// skipped entirely, since SystemSettingsView is IsAdmin and would 403.
export function SystemConfig({ role = "admin" }) {
  const isAdmin = role === "admin";
  const visibleSections = isAdmin ? sections : sections.filter((s) => s.id === "account");
  const [active, setActive] = useState("account"); // TEMPORARY (promo): was isAdmin ? "parking" : "account"
  const [saving, setSaving] = useState(false);
  const [testingTools, setTestingTools] = useState(readTestingTools);
  // Per-browser, like the one above: saved here, not on the server.
  const [alertSound, setAlertSound] = useState(readAlertSound);
  // Why a save was refused. Shown in a dialog, not window.alert, which
  // freezes the whole tab — including the alert poll — until it is answered.
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [pendingAction, setPendingAction] = useState(null); // null | "reset" | "save"
  const [form, setForm] = useState(null);
  const [server, setServer] = useState(null);       // last saved values
  const [defaults, setDefaults] = useState(STATIC_DEFAULTS);
  const [version, setVersion] = useState(0);        // bumped to re-sync uncontrolled inputs
  const [monitorState, setMonitorState] = useState(null);  // "running" | "stopped" | "starting" | null
  const [monitorBusy, setMonitorBusy] = useState(false);
  const [monitorError, setMonitorError] = useState("");

  const adopt = (data) => {
    const f = fromApi(data);
    setForm(f);
    setServer(f);
    setDefaults(defaultsFrom(data));
    setVersion((v) => v + 1);
  };

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      adopt(await getSettings());
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Nothing to load for a non-admin: the only section they get fetches and
  // saves itself.
  useEffect(() => {
    if (isAdmin) load();
    else setLoading(false);
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    getMonitor().then((s) => setMonitorState(s.state)).catch(() => {});
  }, [isAdmin]);

  const toggleMonitor = async () => {
    if (monitorBusy) return;
    setMonitorBusy(true);
    setMonitorError("");
    try {
      const s = monitorState === "stopped" ? await startMonitor() : await stopMonitor();
      setMonitorState(s.state);
    } catch (e) {
      setMonitorError(e.message || "Could not change detection.");
    } finally {
      setMonitorBusy(false);
    }
  };

  const changedKeys = form && server ? FIELD_KEYS.filter((k) => form[k] !== server[k]) : [];
  const isDirty = changedKeys.length > 0;

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const differs = (key) => form && defaults[key] !== undefined && form[key] !== defaults[key];
  const resetKeys = (keys) => {
    setForm((f) => ({ ...f, ...Object.fromEntries(keys.map((k) => [k, defaults[k]])) }));
    setVersion((v) => v + 1);
  };

  const save = async () => {
    setSaving(true);
    setSaveError("");
    try {
      const patch = {};
      changedKeys.forEach((k) => { patch[k] = form[k]; });
      adopt(await saveSettings(patch));
      window.dispatchEvent(new Event("lookout:settings-saved"));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const detection = (prefix, enabledLabel, enabledDesc, confDesc, extra) => (
    <Card title="Detection" onReset={() => resetKeys([`${prefix}_enabled`, `${prefix}_confidence`, ...(extra?.keys ?? [])])}>
      <Toggle label={enabledLabel} desc={enabledDesc} value={form[`${prefix}_enabled`]}
        differs={differs(`${prefix}_enabled`)} onChange={(v) => set(`${prefix}_enabled`, v)} />
      <Slider label="Detection confidence" value={form[`${prefix}_confidence`]} min={10} max={90} unit="%"
        differs={differs(`${prefix}_confidence`)} desc={confDesc}
        onChange={(v) => set(`${prefix}_confidence`, v)} />
      {extra?.node}
    </Card>
  );

  const content = form && {
    parking: (
      <TwoCols
        left={detection("parking", "Parking Obstruction Detection",
          "Flag vehicles parked or blocking the road for too long.",
          "How sure the system must be before it treats something as a vehicle. Lower catches more but makes more mistakes; higher is stricter.")}
        right={
          <Card title="Timings" onReset={() => resetKeys(["parking_dwell", "parking_move_tolerance"])}>
            <Row label="Time before it counts as parked"
              desc="How long a vehicle must stay put to count as parked. A car just driving through never reaches it."
              differs={differs("parking_dwell")}>
              <DurationBox seconds={form.parking_dwell} version={version} onChange={(s) => set("parking_dwell", Math.round(s))} />
            </Row>
            <Row label="Movement allowed while parked"
              desc="How far a vehicle may shift and still count as standing still."
              differs={differs("parking_move_tolerance")}>
              <NumberBox value={form.parking_move_tolerance} min={10} max={120} step={5} unit="px"
                onChange={(v) => set("parking_move_tolerance", Math.round(v))} />
            </Row>
          </Card>
        }
        below={<>
        <Card title="Flagged vehicle photo"
          note="A crop of the one vehicle that crossed the threshold is saved alongside the evidence photo, shown as a 'Flagged vehicle' icon beside Object confidence — useful when more than one vehicle is in the no-parking area at once."
          onReset={() => resetKeys(["parking_flagged_vehicle_enabled"])}>
          <Toggle label="Save a copy of the flagged vehicle"
            desc="One extra small photo per report. Turn off to skip it — detection speed is unaffected either way."
            value={form.parking_flagged_vehicle_enabled}
            onChange={(v) => set("parking_flagged_vehicle_enabled", v)} />
        </Card>
        <InfoBox color="#ef4444">
          The system watches for cars, motorcycles, buses and trucks (tricycles count as motorcycles).
          A vehicle that stays put beyond the set time is flagged as obstructing the road.
        </InfoBox>
        </>}
      />
    ),
    smoking: (
      <TwoCols
        left={detection("smoking", "Smoking detection", "Watch for people smoking in public.",
          "How sure the system must be before it reports a cigarette. Lower catches more at a distance; higher means fewer false alarms.")}
        right={
          <Card title="Timings" onReset={() => resetKeys(["smoking_puff_count", "smoking_puff_window_minutes"])}>
            <Row label="Repeated smoking motion"
              desc="How many hand-to-mouth motions, and in how much time, count as a repeated pattern."
              differs={differs("smoking_puff_count") || differs("smoking_puff_window_minutes")}>
              <NumberBox value={form.smoking_puff_count} min={2} max={10} step={1} unit="motions in" width="w-16"
                onChange={(v) => set("smoking_puff_count", Math.round(v))} />
              <DurationBox seconds={form.smoking_puff_window_minutes * 60} version={version}
                onChange={(s) => set("smoking_puff_window_minutes", Math.round((s / 60) * 100) / 100)} />
            </Row>
            <div className="text-[12px]" style={{ color: "var(--muted-foreground)" }}>{TIMINGS_FOOTER}</div>
          </Card>
        }
        below={<InfoBox color="#6b8cae">
          The system watches for a cigarette in someone&rsquo;s hand. A cigarette seen briefly is flagged for
          monitoring. It&rsquo;s raised further when the person is also seen bringing it to their mouth, again and again.
        </InfoBox>}
      />
    ),
    thief: (
      <TwoCols
        left={detection("thief", "Dangerous weapon detection", "Watch for a person holding a knife.",
          "How sure the system must be before it reports a knife. Lower catches more but makes more mistakes; higher is stricter.")}
        below={<InfoBox color="#dc2626">
          A knife alone is flagged for monitoring. It rises to Possible or Likely only when another person is close by
          and there is a second sign: someone loitering first, or the two people frozen close together.
        </InfoBox>}
      />
    ),
    drinking: (
      <TwoCols
        left={detection("drinking", "Drinking detection", "Watch for people drinking in public.",
          "How sure the system must be before it reports a bottle. Lower catches more but makes more mistakes; higher is stricter.",
          {
            keys: ["drinking_mouth_proximity", "drinking_cooldown_center_dist"],
            node: (
              <>
                <Slider label="Bottle-to-mouth distance" value={form.drinking_mouth_proximity} min={1.5} max={5} step={0.25}
                  unit=" face widths" differs={differs("drinking_mouth_proximity")}
                  desc="How close a bottle must be to someone's mouth to count as raised to drink."
                  onChange={(v) => set("drinking_mouth_proximity", v)} />
                <Slider label="Same-spot radius" value={form.drinking_cooldown_center_dist} min={0.5} max={3} step={0.25}
                  unit="x" differs={differs("drinking_cooldown_center_dist")}
                  desc="How near a new alert must be to a recent one to be treated as the same spot and held back."
                  onChange={(v) => set("drinking_cooldown_center_dist", v)} />
              </>
            ),
          })}
        right={
          <Card title="Timings"
            onReset={() => resetKeys(["drinking_group_duration", "drinking_min_group", "drinking_start", "drinking_end"])}>
            <Row label="Gathering stay time before an alert"
              desc="How long a group with a bottle must stay together before the alert appears. It is counted first; the alert shows when this time is reached (minimum 1 minute)."
              differs={differs("drinking_group_duration")}>
              <DurationBox seconds={form.drinking_group_duration} version={version}
                onChange={(s) => set("drinking_group_duration", Math.round(s))} />
            </Row>
            <Row label="Minimum group size" desc="How many people together count as a group."
              differs={differs("drinking_min_group")}>
              <NumberBox value={form.drinking_min_group} min={2} max={20} step={1} unit="people"
                onChange={(v) => set("drinking_min_group", Math.round(v))} />
            </Row>
            <Row label="Evening hours" desc="The hours when drinking in public is more likely."
              differs={differs("drinking_start") || differs("drinking_end")}>
              <TimeBox value={form.drinking_start} onChange={(v) => set("drinking_start", v)} />
              <span className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>to</span>
              <TimeBox value={form.drinking_end} onChange={(v) => set("drinking_end", v)} />
            </Row>
            <div className="text-[12px]" style={{ color: "var(--muted-foreground)" }}>{TIMINGS_FOOTER}</div>
          </Card>
        }
        below={<InfoBox color="#8b5cf6">
          The system watches for bottles. A bottle seen briefly is flagged for monitoring. It&rsquo;s raised further
          when people stay together as a group, stay at the spot for a long time, or raise the bottle to their mouth.
        </InfoBox>}
      />
    ),
    disposal: (
      <TwoCols
        left={detection("disposal", "Abandoned Waste Detection",
          "Flag rubbish that is dumped and then left behind.",
          "Minimum bag-recognition score before the system considers an object at all. This detector uses description-based matching rather than trained examples, so a correct match typically scores 15–25% and a far-away one as low as 10% — keep this low. Recognition alone is 40 of 100 points; the rest comes from drop evidence (spot change, person beside it, person leaving).")}
        right={
          <Card title="Timings" onReset={() => resetKeys(["disposal_static_seconds", "disposal_cooldown",
                                    "disposal_recheck_enabled", "disposal_presence_recheck_enabled"])}>
            <Row label="Time before it counts as left behind"
              desc="How long an object must sit completely still before it is checked for garbage. Moving objects (people, vehicles) never trigger this. Increase at night to avoid false positives from headlights and shadows."
              differs={differs("disposal_static_seconds")}>
              <DurationBox seconds={form.disposal_static_seconds} version={version}
                onChange={(s) => set("disposal_static_seconds", Math.round(s))} />
            </Row>
            <Row label="Keep a spot claimed for"
              desc="After rubbish disappears from a spot, how long before the same spot can register a new violation. Rubbish at a different location always counts separately."
              differs={differs("disposal_cooldown")}>
              <DurationBox seconds={form.disposal_cooldown} version={version}
                onChange={(s) => set("disposal_cooldown", Math.round(s))} />
            </Row>
            <Toggle label="Recheck rejected objects"
              desc="When a possible bag fails the bag check, ask again later rather than writing it off for good. Turn off to spend no further model passes on it once rejected — the duration below is then unused."
              value={form.disposal_recheck_enabled}
              onChange={(v) => set("disposal_recheck_enabled", v)} />
            <Row label="Wait before checking a rejected object again"
              desc="After an object fails the bag check, how long before it is re-examined. Useful when a passer-by briefly obscures a real bag. Has no effect while rechecking is off, above."
              differs={differs("disposal_recheck_seconds")}>
              <DurationBox seconds={form.disposal_recheck_seconds} version={version}
                disabled={!form.disposal_recheck_enabled}
                onChange={(s) => set("disposal_recheck_seconds", Math.round(s))} />
            </Row>
            <Toggle label="Recheck a confirmed bag's presence"
              desc="While a confirmed bag is too still for the camera to track directly, periodically re-ask the model whether it's still there. Turn off to ask only once and let the pin run its own 30-minute cap instead — fewer model passes, but a bag that's picked up early is noticed later."
              value={form.disposal_presence_recheck_enabled}
              onChange={(v) => set("disposal_presence_recheck_enabled", v)} />
            <Row label="Wait before re-checking a confirmed bag's presence"
              desc="How often a confirmed bag that stage 1 can no longer see on its own is re-asked whether it's still there. This is the knob that fires repeatedly while a bag sits through an owner-hold or the collection window — shorter notices a pickup sooner, longer spends fewer model passes. Has no effect while rechecking is off, above."
              differs={differs("disposal_presence_recheck_seconds")}>
              <DurationBox seconds={form.disposal_presence_recheck_seconds} version={version}
                disabled={!form.disposal_presence_recheck_enabled}
                onChange={(s) => set("disposal_presence_recheck_seconds", Math.round(s))} />
            </Row>
            <Row label="Learn the empty scene for"
              desc="Warm-up time before detection starts. Objects already on the ground at startup are treated as background and ignored."
              differs={differs("disposal_warmup_seconds")}>
              <DurationBox seconds={form.disposal_warmup_seconds} version={version}
                onChange={(s) => set("disposal_warmup_seconds", Math.round(s))} />
            </Row>
            <Row label="Same-spot radius"
              desc="Two pieces of rubbish within this distance share one violation record. Anything further apart is reported as a separate violation."
              differs={differs("disposal_cooldown_dist")}>
              <NumberBox value={form.disposal_cooldown_dist} min={10} max={300} step={5} unit="px"
                onChange={(v) => set("disposal_cooldown_dist", v)} />
            </Row>
            <div className="text-[12px]" style={{ color: "var(--muted-foreground)" }}>{TIMINGS_FOOTER}</div>
          </Card>
        }
        below={<>
        <Card title="Waste collection hours"
          note="Bags set out during collection hours are held on the watchlist and only reported if still there when the window ends. Outside these hours they are reported immediately."
          onReset={() => resetKeys(["disposal_collection_enabled", "disposal_collection_start",
                                    "disposal_collection_end", "disposal_collection_days"])}>
          <Toggle label="Allow garbage during collection hours"
            desc="Disable to report every left-behind bag regardless of time."
            value={form.disposal_collection_enabled}
            onChange={(v) => set("disposal_collection_enabled", v)} />
          <Row label="Collection hours" desc="Window when garbage may be set out. End time must be after start time."
            differs={differs("disposal_collection_start") || differs("disposal_collection_end")}>
            <TimeBox value={form.disposal_collection_start} onChange={(v) => set("disposal_collection_start", v)} />
            <span className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>to</span>
            <TimeBox value={form.disposal_collection_end} onChange={(v) => set("disposal_collection_end", v)} />
          </Row>
          <Row label="Collection days" desc="Days when the collection window applies. Bags set out on unticked days are reported immediately."
            differs={differs("disposal_collection_days")}>
            <DayPicker value={form.disposal_collection_days} onChange={(v) => set("disposal_collection_days", v)} />
          </Row>
        </Card>
        <Card title="What to ignore"
          onReset={() => resetKeys(["disposal_ignore_movers"])}>
          <Toggle label="Ignore people and vehicles"
            desc="Skip objects overlapping a detected person, car, motorbike, or bicycle. A person standing still mimics a dumped object — keep this on unless the camera sees no people or traffic."
            value={form.disposal_ignore_movers}
            onChange={(v) => set("disposal_ignore_movers", v)} />
        </Card>
        <Card title="Waiting for the owner to leave"
          note="A report is held while the person who placed the object is still beside it. Passers-by after the drop do not hold it."
          onReset={() => resetKeys(["disposal_owner_radius", "disposal_owner_away_seconds",
                                    "disposal_owner_max_hold"])}>
          <Row label="How close counts as standing over it"
            desc="A person within this distance when the object appears is treated as its owner. Set too wide and bystanders hold the report; too narrow and the real owner is missed."
            differs={differs("disposal_owner_radius")}>
            <NumberBox value={form.disposal_owner_radius} min={20} max={400} step={10} unit="px"
              onChange={(v) => set("disposal_owner_radius", v)} />
          </Row>
          <Row label="Owner must be away for"
            desc="How long the owner must be gone before the report is filed. Distinguishes a vendor tending their goods from someone who has abandoned rubbish."
            differs={differs("disposal_owner_away_seconds")}>
            <DurationBox seconds={form.disposal_owner_away_seconds} version={version}
              onChange={(s) => set("disposal_owner_away_seconds", Math.round(s))} />
          </Row>
          <Row label="Report anyway after"
            desc="Maximum wait for an owner to leave. If they never go, the object is still reported after this time. Counted from when the object appeared."
            differs={differs("disposal_owner_max_hold")}>
            <DurationBox seconds={form.disposal_owner_max_hold} version={version}
              onChange={(s) => set("disposal_owner_max_hold", Math.round(s))} />
          </Row>
        </Card>
        <Card title="Object crop photo"
          note="The crop actually handed to the bag check is saved alongside the evidence photo, shown as a 'What was shown' icon beside Object confidence."
          onReset={() => resetKeys(["disposal_object_crop_enabled"])}>
          <Toggle label="Save a copy of what was shown"
            desc="One extra small photo per report. Turn off to skip it — detection speed is unaffected either way."
            value={form.disposal_object_crop_enabled}
            onChange={(v) => set("disposal_object_crop_enabled", v)} />
        </Card>
        <Card title="Object size"
          note="Size limits for objects the detector will consider. Raise the minimum if too many small specks or shadows are being flagged."
          onReset={() => resetKeys(["disposal_min_area", "disposal_max_area"])}>
          <Row label="Smallest object to consider"
            desc="Minimum size as a share of the frame. Too small and camera grain, shadows, and compression artifacts register as objects."
            differs={differs("disposal_min_area")}>
            <NumberBox value={form.disposal_min_area} min={0.01} max={5} step={0.01} unit="% of view"
              width="w-24" onChange={(v) => set("disposal_min_area", v)} />
          </Row>
          <Row label="Largest object to consider"
            desc="Objects larger than this are ignored — prevents sudden lighting changes (a cloud crossing the sun) from registering as one enormous object."
            differs={differs("disposal_max_area")}>
            <NumberBox value={form.disposal_max_area} min={1} max={100} step={1} unit="% of view"
              width="w-24" onChange={(v) => set("disposal_max_area", v)} />
          </Row>
        </Card>
        <InfoBox color="#22c55e">
          The system watches for something that appears, stops moving, and is then confirmed to be a
          garbage or plastic bag. People and vehicles passing through are ignored because they never
          stop. Note that rubbish already lying there when the camera starts is treated as part of
          the scene and is not flagged.
        </InfoBox>
        </>}
      />
    ),
    system: (
      <TwoCols
        left={
          <Card title="Alerts and records" onReset={() => resetKeys(["evidence_retention_days", "evidence_auto_purge", "dispatcher_blur_toggle", "auto_start_detection", "far_mode"])}>
            <Slider label="Evidence retention" value={form.evidence_retention_days} min={7} max={90} unit=" days"
              differs={differs("evidence_retention_days")}
              desc="How long alert images and clips are kept before they may be deleted (RA 10173 storage limitation). The alert records themselves are always kept."
              onChange={(v) => set("evidence_retention_days", v)} />
            <Toggle label="Delete old evidence automatically"
              desc="When on, images and clips older than the retention period are deleted on a schedule."
              value={form.evidence_auto_purge} differs={differs("evidence_auto_purge")}
              onChange={(v) => set("evidence_auto_purge", v)} />
            <Toggle label="Let dispatchers turn off blur"
              desc="Faces in evidence videos are always blurred for dispatchers. When on, dispatchers get the same Blur on/off button as administrators and can view the unblurred video. Officers never can."
              value={form.dispatcher_blur_toggle} differs={differs("dispatcher_blur_toggle")}
              onChange={(v) => set("dispatcher_blur_toggle", v)} />
            <Toggle label="Start detection automatically"
              desc="When on, live monitoring starts a few seconds after LookOut starts."
              value={form.auto_start_detection} differs={differs("auto_start_detection")}
              onChange={(v) => set("auto_start_detection", v)} />
            {/* Start Detection button — available without testing tools */}
            <div className="rounded-xl px-3.5 py-3 space-y-2"
              style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[14px] font-medium" style={{ color: "var(--foreground)" }}>Start Detection</div>
                  <div className="text-[13px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>
                    Starts the detectors that are switched on in Settings on the live camera if reachable: smoking, drinking, dangerous weapon, parking, and waste. A detector that is off is skipped.
                  </div>
                </div>
                {monitorState !== null && (
                  <button onClick={toggleMonitor} disabled={monitorBusy}
                    className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-[13px] font-medium flex-shrink-0"
                    style={monitorState === "stopped"
                      ? { background: "#22c55e", color: "#08130a" }
                      : { background: "rgba(239,68,68,0.12)", color: "#ef4444", border: "1px solid rgba(239,68,68,0.35)" }}>
                    {monitorBusy ? <Loader2 size={12} className="animate-spin" /> : monitorState === "stopped" ? <Play size={12} /> : <Square size={12} />}
                    {monitorState === "stopped" ? "Start" : monitorState === "starting" ? "Starting…" : "Stop"}
                  </button>
                )}
              </div>
              <div className="text-[12px] px-1" style={{ color: "var(--muted-foreground)" }}>
                Parking and Waste require a zone drawn in Feeds → Edge Zones before they can run.
              </div>
              {monitorError && (
                <div className="text-[12px] px-1" style={{ color: "#ef4444" }}>{monitorError}</div>
              )}
            </div>
            <Toggle label="Long-range scanning"
              desc="When on, each frame is scanned in four sections to catch objects far from the camera. Slower but more sensitive at distance. Turn off when the camera is close to what it watches — runs several times faster."
              value={form.far_mode} differs={differs("far_mode")}
              onChange={(v) => set("far_mode", v)} />
            <Toggle label="Show Tools"
              value={testingTools} differs={testingTools}
              onChange={(v) => { writeTestingTools(v); setTestingTools(v); }} />
            <Toggle label="Alert sound"
              desc="Plays a chime when a new violation arrives. Takes effect right away — no need to save. Also reachable from the notification bell."
              value={alertSound} differs={!alertSound}
              onChange={(v) => { writeAlertSound(v); setAlertSound(v); }} />
          </Card>
        }
        right={
          <div className="space-y-4">
            <Card title="Continuous recording"
              note="Everything the camera sees, not only the violations. It records whenever LookOut is running and the camera is reachable — whether or not detection is on — and the oldest footage is deleted automatically to make room for the newest."
              onReset={() => resetKeys(["recording_enabled", "recording_mode", "recording_segment_minutes", "recording_retention_days", "recording_max_gb", "recording_timestamp"])}>
              <Toggle label="Record continuously"
                desc="On by default. Independent of detection: stopping monitoring on Feeds does not stop the tape. The archive is browsed from Feeds, under Recordings."
                value={form.recording_enabled} differs={differs("recording_enabled")}
                onChange={(v) => set("recording_enabled", v)} />
              <Row label="Recording quality"
                desc="Processed: matches alert clip quality (1280px). Normal: full-resolution stream copy, no re-encoding, ~4× more disk. Both: runs two recordings simultaneously."
                differs={differs("recording_mode")}>
                <Choice value={form.recording_mode} onChange={(v) => set("recording_mode", v)}
                  options={[["clip", "Processed"], ["source", "Normal"], ["both", "Both"]]} />
              </Row>
              <Row label="Length of each file"
                desc="A file can only be played once it is finished, so this is also how far behind the present the archive ends."
                differs={differs("recording_segment_minutes")}>
                <NumberBox value={form.recording_segment_minutes} min={1} max={60} unit=" min"
                  onChange={(v) => set("recording_segment_minutes", Math.round(v))} />
              </Row>
              <Row label="Keep footage for"
                desc="Older footage is deleted to make room. Unlike alert evidence this has no off switch: the alternative is not that footage is kept, it is that the disk fills and recording stops."
                differs={differs("recording_retention_days")}>
                <NumberBox value={form.recording_retention_days} min={1} max={90} unit=" days"
                  onChange={(v) => set("recording_retention_days", Math.round(v))} />
              </Row>
              <Row label="Disk the recordings may use"
                desc="Whichever limit is reached first wins. Check the free space shown under Recordings before raising this."
                differs={differs("recording_max_gb")}>
                <NumberBox value={form.recording_max_gb} min={1} max={2000} unit=" GB"
                  onChange={(v) => set("recording_max_gb", Math.round(v))} />
              </Row>
              <Toggle label="Show the date and time on the recording"
                desc="Stamps the date and time onto the video, so a file saved to USB still carries its own time. Not available in Original mode, which copies the camera stream without re-encoding."
                value={form.recording_timestamp} differs={differs("recording_timestamp")}
                onChange={(v) => set("recording_timestamp", v)} />
              <div className="flex justify-end pt-1">
                <button
                  onClick={() => window.dispatchEvent(new CustomEvent("lookout:open-recordings"))}
                  className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-[13px] font-medium"
                  style={{ background: "var(--border)", color: "var(--foreground)" }}
                  onMouseEnter={(e) => { e.currentTarget.style.opacity = "0.75"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.opacity = "1"; }}>
                  <Film size={13} />
                  Browse Recordings
                </button>
              </div>
            </Card>
            <Card title="Event confirmation" onReset={() => resetKeys(["object_confirm_seconds", "cue_hold_seconds", "monitoring_min_seconds"])}>
              <Row label="How long an object must be seen"
                desc="How long a bottle, cigarette or knife must stay in view before the system starts watching it."
                differs={differs("object_confirm_seconds")}>
                <DurationBox seconds={form.object_confirm_seconds} version={version}
                  onChange={(s) => set("object_confirm_seconds", Math.round(s * 2) / 2)} />
              </Row>
              <Row label="How long a behaviour still counts"
                desc="How long something like a hand raised to the mouth still counts after it was last seen. Keeps an alert steady instead of flickering."
                differs={differs("cue_hold_seconds")}>
                <DurationBox seconds={form.cue_hold_seconds} version={version}
                  onChange={(s) => set("cue_hold_seconds", Math.round(s * 2) / 2)} />
              </Row>
              <Row label="Shortest event worth keeping"
                desc="A Monitoring event shorter than this that never grew is dropped. Filters out vehicles and people passing through."
                differs={differs("monitoring_min_seconds")}>
                <DurationBox seconds={form.monitoring_min_seconds} version={version}
                  onChange={(s) => set("monitoring_min_seconds", Math.round(s * 2) / 2)} />
              </Row>
              <div className="text-[12px]" style={{ color: "var(--muted-foreground)" }}>{TIMINGS_FOOTER}</div>
            </Card>
            <Card title="AI checker"
              note="A local AI model looks at a short clip and describes the scene. It only adds context and a suggestion; it never changes an alert's status."
              onReset={() => resetKeys(["vlm_enabled", "vlm_model", "vlm_model_holdup", "vlm_frames"])}>
              <Toggle label="AI checker" desc="Turn the AI checker on or off. Everything runs on this computer — nothing is sent anywhere."
                value={form.vlm_enabled} differs={differs("vlm_enabled")} onChange={(v) => set("vlm_enabled", v)} />
              <Row label="Model for smoking and drinking" desc="A smaller model is faster and fits alongside detection."
                differs={differs("vlm_model")}>
                <input type="text" value={form.vlm_model} onChange={(e) => set("vlm_model", e.target.value)}
                  className="w-48 px-2 py-1 rounded-lg text-[14px] outline-none" style={inputStyle} />
              </Row>
              <Row label="Model for dangerous weapons"
                desc="A larger model for weapon sightings, where reading the scene correctly matters most. It is slower, so the AI note for one appears a little later. Leave blank to use the model above."
                differs={differs("vlm_model_holdup")}>
                <input type="text" value={form.vlm_model_holdup} onChange={(e) => set("vlm_model_holdup", e.target.value)}
                  className="w-48 px-2 py-1 rounded-lg text-[14px] outline-none" style={inputStyle} />
              </Row>
              <Row label="Frames per check"
                desc="How many video frames the AI looks at each time. More frames give it more to go on but take longer."
                differs={differs("vlm_frames")}>
                <NumberBox value={form.vlm_frames} min={8} max={12} step={1} unit="frames"
                  onChange={(v) => set("vlm_frames", Math.min(12, Math.max(8, Math.round(v))))} />
              </Row>
            </Card>
          </div>
        }
      />
    ),
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 h-14 flex-shrink-0"
        style={{ borderBottom: "1px solid var(--border)" }}>
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-bold" style={{ color: "var(--foreground)" }}>Settings</h1>
          <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>{active === "account" ? "Your own sign-in details and alert preferences" : "Admin only · changes apply within a few seconds"}</span>
        </div>
        {/* These act on the barangay's settings, not on your account -- the
            account section brings its own Save, and two of them in one header
            is the kind of thing that gets the wrong one pressed. */}
        {active !== "account" && (
        <div className="flex gap-2">
          <button
            onClick={() => setPendingAction("reset")}
            disabled={loading || saving || !isDirty}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50"
            style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}
          >
            <RotateCcw size={11} /> Discard changes
          </button>
          <button
            onClick={() => setPendingAction("save")}
            disabled={loading || saving || !isDirty}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all disabled:opacity-50"
            style={{ background: saved ? "#10b981" : "var(--primary)", color: saved ? "#fff" : "var(--primary-foreground)" }}
          >
            <Save size={11} /> {saved ? "Saved!" : saving ? "Saving…" : "Save changes"}
          </button>
        </div>
        )}
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Section nav. Hidden when My Account is the only section there is. */}
        {visibleSections.length > 1 && (
        <div className="w-44 flex-shrink-0 p-3 space-y-0.5 overflow-y-auto"
          style={{ borderRight: "1px solid var(--border)" }}>
          {visibleSections.map((s) => {
            const Icon = s.icon;
            const isActive = active === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setActive(s.id)}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left transition-all text-[15px] font-medium"
                style={{
                  background: isActive ? `${s.color}12` : "transparent",
                  color: isActive ? s.color : "var(--muted-foreground)",
                  border: `1px solid ${isActive ? s.color + "20" : "transparent"}`,
                }}
              >
                <Icon size={14} /> {s.label}
              </button>
            );
          })}
        </div>
        )}

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5">
          <div className="max-w-5xl">
            {/* Account first and outside the settings gate: it fetches its own
                data and saves itself, so a settings load that is slow or has
                failed must not hide it. */}
            {active === "account" ? (
              <AccountPage embedded />
            ) : loading ? (
              <div className="flex flex-col items-center justify-center py-16 gap-2">
                <Loader2 size={24} className="animate-spin" style={{ color: "var(--muted-foreground)" }} />
                <div className="text-sm font-medium" style={{ color: "var(--foreground)" }}>Loading settings…</div>
              </div>
            ) : loadError ? (
              <div className="flex flex-col items-center justify-center py-16 gap-2">
                <AlertTriangle size={24} style={{ color: "#ef4444" }} />
                <div className="text-sm font-medium" style={{ color: "var(--foreground)" }}>Failed to load settings</div>
                <div className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>{loadError}</div>
              </div>
            ) : (
              content?.[active]
            )}
          </div>
        </div>
      </div>

      {pendingAction && (() => {
        const config = pendingAction === "reset"
          ? {
              iconColor: "#ef4444", iconBg: "rgba(239,68,68,0.12)", Icon: RotateCcw,
              title: "Discard unsaved changes?",
              message: "This reloads the last saved settings — any edits you haven't saved will be lost.",
              confirmLabel: "Yes, discard", confirmColor: "#ef4444",
              run: load,
            }
          : {
              iconColor: "#10b981", iconBg: "rgba(16,185,129,0.12)", Icon: Save,
              title: "Save these settings?",
              message: "Changes apply within a few seconds — the detectors will use these values right away.",
              confirmLabel: "Yes, save", confirmColor: "#10b981",
              run: save,
            };
        const Icon = config.Icon;
        return (
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center p-4"
            style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(4px)" }}
            onClick={() => setPendingAction(null)}
          >
            <div
              className="w-full max-w-xs rounded-2xl overflow-hidden shadow-2xl"
              style={{ background: "var(--card)", border: "1px solid var(--border)" }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 pt-5 pb-4 flex flex-col items-center text-center gap-3">
                <div className="w-10 h-10 rounded-full flex items-center justify-center"
                  style={{ background: config.iconBg }}>
                  <Icon size={18} style={{ color: config.iconColor }} />
                </div>
                <div>
                  <div className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>{config.title}</div>
                  <div className="text-[14px] mt-1" style={{ color: "var(--muted-foreground)" }}>{config.message}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 px-5 pb-5">
                <button onClick={() => setPendingAction(null)}
                  className="flex-1 px-4 py-2 rounded-xl text-sm font-medium"
                  style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>
                  Cancel
                </button>
                <button onClick={() => { setPendingAction(null); config.run(); }}
                  className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium"
                  style={{ background: config.confirmColor, color: "#fff" }}>
                  <Icon size={13} /> {config.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <NoticeDialog
        open={!!saveError}
        title="Settings not saved"
        body={saveError ? `${saveError} Nothing was changed — your edits are still here, so you can try again.` : ""}
        onClose={() => setSaveError("")}
      />
    </div>
  );
}
