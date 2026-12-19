import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Loader2, Receipt, Ticket, Wallet, Leaf, Lock, ImagePlus, FileText, Camera } from "lucide-react";
import { settleCitation, reopenCitation, getCitationFileBlob, attachReport } from "./api";
import { ConfirmDialog } from "./ConfirmDialog";
import { peso, fileSize } from "./settlementFormat";

// Closing a violation record. Admin only: the buttons that open these are only
// drawn for an admin, and the server refuses everyone else regardless.
//
// Every settlement is BOTH payment and community service, so there is no
// "how was it settled" choice; the server saves the type as "Both".

const FIELD_H = 36;

// A picture's address made in the effect that also revokes it. Made during
// render instead, React's StrictMode runs the cleanup once straight away and
// the picture is left pointing at an address that no longer exists.
function useFileUrl(file) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    if (!file) return undefined;
    const made = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address must be made where it is revoked
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return file ? url : null;
}

function Shell({ title, subtitle, onClose, children, footer }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    ref.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.55)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-label={title}
        className="w-full rounded-2xl shadow-2xl flex flex-col outline-none"
        style={{ maxWidth: 520, background: "var(--card)", border: "1px solid var(--border)", maxHeight: "92vh" }}>
        <div className="flex items-start justify-between gap-3 px-5 py-4" style={{ borderBottom: "1px solid var(--border)" }}>
          <div>
            <h2 className="text-base font-bold" style={{ color: "var(--foreground)" }}>{title}</h2>
            {subtitle && <p className="text-[13px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>{subtitle}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg flex-shrink-0"
            style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}><X size={14} /></button>
        </div>
        <div className="px-5 py-4 overflow-y-auto space-y-3">{children}</div>
        <div className="px-5 py-3 flex items-center gap-2" style={{ borderTop: "1px solid var(--border)" }}>{footer}</div>
      </div>
    </div>
  );
}

const inputStyle = {
  height: FIELD_H, background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)",
};

function Field({ label, error, children, required }) {
  return (
    <div>
      <span className="block text-[13px] font-semibold mb-1" style={{ color: "var(--muted-foreground)" }}>
        {label}{required && <span style={{ color: "#ef4444" }}> *</span>}
      </span>
      {children}
      {error && <span className="block text-[12px] mt-1" style={{ color: "#ef4444" }}>{error}</span>}
    </div>
  );
}

function Section({ icon: Icon, title, children }) {
  return (
    <section className="rounded-xl p-3 space-y-3" style={{ border: "1px solid var(--border)" }}>
      <h3 className="flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-wide" style={{ color: "var(--foreground)" }}>
        <Icon size={13} style={{ color: "var(--muted-foreground)" }} /> {title}
      </h3>
      {children}
    </section>
  );
}

// A picked picture at full size. Escape closes only this (capture phase +
// stopImmediatePropagation), not the dialog underneath it.
function Lightbox({ url, name, onClose }) {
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
    <div className="fixed inset-0 z-[95] flex items-center justify-center p-6" role="dialog" aria-label={name || "Picture"}
      style={{ background: "rgba(0,0,0,0.85)" }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <button type="button" onClick={onClose} aria-label="Close picture" className="absolute top-4 right-4 p-2 rounded-full"
        style={{ background: "rgba(255,255,255,0.15)", color: "#fff" }}><X size={16} /></button>
      <img src={url} alt={name || ""} className="rounded-lg" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
    </div>,
    document.body,
  );
}

// The laptop's camera, for photographing a paper receipt or ticket instead of
// saving a picture first. A browser only offers it on https or localhost, and
// only after the person allows it, so every way it can fail says so in words.
// The stream is stopped on every way out (capture, cancel, Escape, unmount) --
// a camera light left on after the dialog closes is the worst failure here.
function CameraModal({ label, onCapture, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [shot, setShot] = useState(null);   // { blob, url } once a picture is taken
  const [cameras, setCameras] = useState([]);  // every camera the browser can see
  const [deviceId, setDeviceId] = useState(""); // "" = the browser's own default

  const stop = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  // Starts (or restarts, when another camera is picked) the stream. No
  // facingMode on purpose: "environment" asks for a REAR camera, which a PC
  // does not have, so Windows answered with the phone linked through Phone
  // Link. With no preference the browser opens the PC's own webcam.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const video = deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
          : { width: { ideal: 1920 }, height: { ideal: 1080 } };
        const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        stop();
        streamRef.current = stream;
        const v = videoRef.current;
        if (v) { v.srcObject = stream; await v.play().catch(() => {}); }
        setReady(true);
        setError("");
        // Names are only available once permission is granted, so list now.
        const all = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        setCameras(all.filter((d) => d.kind === "videoinput"));
        if (!deviceId) setDeviceId(stream.getVideoTracks()[0]?.getSettings().deviceId ?? "");
      } catch (e) {
        if (cancelled) return;
        setReady(false);
        setError(
          e?.name === "NotAllowedError" || e?.name === "SecurityError"
            ? "Camera access is blocked. Allow the camera for this site in your browser's address bar, then try again."
            : e?.name === "NotFoundError" || e?.name === "OverconstrainedError"
              ? "No camera was found on this device."
              : e?.name === "NotReadableError"
                ? "The camera is being used by another app. Close it and try again."
                : "The camera could not be started.");
      }
    })();
    return () => { cancelled = true; };
  }, [deviceId]);

  // Whatever the stream, it is released when the window goes away.
  useEffect(() => () => stop(), []);

  // Capture phase and stopImmediatePropagation, so Escape closes only the
  // camera and not the Settle dialog underneath it.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const capture = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d").drawImage(v, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) { setError("The picture could not be taken. Try again."); return; }
      setShot({ blob, url: URL.createObjectURL(blob) });
    }, "image/jpeg", 0.9);
  };

  const use = () => {
    if (!shot) return;
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const file = new File([shot.blob], `camera-${stamp}.jpg`, { type: "image/jpeg" });
    stop();
    onCapture(file);
  };

  const close = () => { stop(); onClose(); };
  const btn = { background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" };

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.7)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-label={`Take a photo: ${label}`} className="w-full rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        style={{ maxWidth: 640, background: "var(--card)", border: "1px solid var(--border)", maxHeight: "92vh" }}>
        <div className="flex items-center justify-between gap-3 px-5 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
          <h2 className="text-[15px] font-bold" style={{ color: "var(--foreground)" }}>Take a photo · {label}</h2>
          <button onClick={close} aria-label="Close camera" className="p-1.5 rounded-lg"
            style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}><X size={14} /></button>
        </div>
        {cameras.length > 1 && !shot && (
          <div className="px-5 py-2 flex items-center gap-2" style={{ borderBottom: "1px solid var(--border)" }}>
            <label htmlFor="cam-pick" className="text-[12px] font-semibold flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>Camera</label>
            <select id="cam-pick" value={deviceId} onChange={(e) => { setReady(false); setDeviceId(e.target.value); }}
              className="flex-1 min-w-0 text-[13px] rounded-lg px-2" style={{ ...inputStyle, height: 32 }}>
              {cameras.map((c, i) => <option key={c.deviceId || i} value={c.deviceId}>{c.label || `Camera ${i + 1}`}</option>)}
            </select>
          </div>
        )}
        <div className="relative flex items-center justify-center" style={{ background: "#000", minHeight: 240 }}>
          <video ref={videoRef} playsInline muted className="w-full"
            style={{ maxHeight: "60vh", display: shot || error ? "none" : "block" }} />
          {shot && <img src={shot.url} alt="Captured" className="w-full" style={{ maxHeight: "60vh", objectFit: "contain" }} />}
          {error && <p className="px-6 py-10 text-center text-[13px]" style={{ color: "#fca5a5" }}>{error}</p>}
          {!ready && !error && !shot && <Loader2 size={22} className="animate-spin absolute" style={{ color: "#fff" }} />}
        </div>
        <div className="px-5 py-3 flex items-center justify-end gap-2" style={{ borderTop: "1px solid var(--border)" }}>
          {shot ? (
            <>
              <button type="button" onClick={() => setShot(null)} className="px-3.5 py-2 rounded-xl text-[13px] font-semibold" style={btn}>Retake</button>
              <button type="button" onClick={use} className="px-3.5 py-2 rounded-xl text-[13px] font-semibold"
                style={{ background: "#10b981", color: "#fff" }}>Use photo</button>
            </>
          ) : (
            <>
              <button type="button" onClick={close} className="px-3.5 py-2 rounded-xl text-[13px] font-semibold" style={btn}>Cancel</button>
              <button type="button" onClick={capture} disabled={!ready}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[13px] font-semibold disabled:opacity-50"
                style={{ background: "#10b981", color: "#fff" }}><Camera size={14} /> Capture</button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// An image picker the same height as a text input: a small preview, the file's
// name, and one "Choose" / "Remove" button inside the box.
function ImagePick({ file, onChange, invalid, label, existing }) {
  const inputRef = useRef(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const hasCamera = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  const preview = useFileUrl(file);
  const [viewing, setViewing] = useState(false);
  return (
    <div className="flex items-center gap-2 px-2 rounded-lg" aria-label={label}
      style={{ ...inputStyle, borderColor: invalid ? "#ef4444" : "var(--border)" }}>
      {!file && existing
        ? <ProofThumb citationId={existing.citationId} kind={existing.kind} size={24} label={label} />
        : preview
        ? (
          <button type="button" onClick={() => setViewing(true)} aria-label={`View picture: ${file.name}`} title="Click to view"
            className="flex-shrink-0 rounded" style={{ width: 24, height: 24, cursor: "zoom-in", padding: 0, border: 0, background: "none" }}>
            <img src={preview} alt="" className="rounded object-cover" style={{ width: 24, height: 24 }} />
          </button>
        )
        : <ImagePlus size={14} className="flex-shrink-0" style={{ color: "var(--muted-foreground)" }} />}
      <span className="flex-1 min-w-0 truncate text-[13px]" style={{ color: file || existing ? "var(--foreground)" : "var(--muted-foreground)", cursor: file ? "zoom-in" : undefined }}
        onClick={file ? () => setViewing(true) : undefined}>
        {file ? file.name : existing ? "Photo already attached" : "No image"}
      </span>
      {existing && !file && <span className="text-[11px] font-semibold flex-shrink-0" style={{ color: "#10b981" }}>Attached</span>}
      {!file && hasCamera && (
        <button type="button" onClick={() => setCameraOpen(true)} aria-label={`Take a photo with the camera: ${label}`}
          title="Take a photo with the camera"
          className="flex items-center gap-1 text-[12px] font-semibold px-2 py-0.5 rounded-md flex-shrink-0"
          style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" }}>
          <Camera size={12} /> Camera
        </button>
      )}
      <button type="button" onClick={() => (file ? onChange(null) : inputRef.current?.click())}
        className="text-[12px] font-semibold px-2 py-0.5 rounded-md flex-shrink-0"
        style={{ background: "var(--card)", border: "1px solid var(--border)", color: file ? "#ef4444" : "var(--foreground)" }}>
        {file ? "Remove" : existing ? "Replace" : "Choose"}
      </button>
      {viewing && preview && <Lightbox url={preview} name={file?.name} onClose={() => setViewing(false)} />}
      {cameraOpen && (
        <CameraModal label={label} onClose={() => setCameraOpen(false)}
          onCapture={(f) => { setCameraOpen(false); onChange(f); }} />
      )}
      <input ref={inputRef} type="file" accept="image/jpeg,image/png" className="hidden"
        onChange={(e) => { onChange(e.target.files?.[0] ?? null); e.target.value = ""; }} />
    </div>
  );
}

// One read-only line on the review step. An empty value says so, rather than
// leaving a gap that looks like a bug.
function ReviewRow({ label, children }) {
  const empty = children == null || children === "";
  return (
    <div className="flex items-start justify-between gap-4 text-[13px]">
      <span className="flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>{label}</span>
      <span className="text-right min-w-0" style={{ color: empty ? "var(--muted-foreground)" : "var(--foreground)", overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
        {empty ? "\u2014" : children}
      </span>
    </div>
  );
}

function ReviewImage({ file }) {
  const url = useFileUrl(file);
  const [viewing, setViewing] = useState(false);
  if (!url) return null;
  return (
    <>
      <button type="button" onClick={() => setViewing(true)} aria-label={`View picture: ${file.name}`} title="Click to view"
        className="flex-shrink-0" style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in" }}>
        <img src={url} alt="" className="rounded-lg object-cover" style={{ width: 84, height: 84, border: "1px solid var(--border)" }} />
      </button>
      {viewing && <Lightbox url={url} name={file.name} onClose={() => setViewing(false)} />}
    </>
  );
}

// Rows on the left, the section's picture (if it has one) on the right, so a
// picture never stretches the dialog downward.
function ReviewBody({ file, children }) {
  return (
    <div className="flex items-start gap-3">
      <div className="flex-1 min-w-0 space-y-2">{children}</div>
      <ReviewImage file={file} />
    </div>
  );
}

// Same box as ImagePick, for a report (PDF, Word or an image).
function FilePick({ file, existing, onChange, label }) {
  const inputRef = useRef(null);
  const name = file ? file.name : existing ? `${existing.name} \u00b7 ${fileSize(existing.size)}` : "No file";
  return (
    <div className="flex items-center gap-2 px-2 rounded-lg" aria-label={label} style={inputStyle}>
      <FileText size={14} className="flex-shrink-0" style={{ color: file || existing ? "var(--foreground)" : "var(--muted-foreground)" }} />
      <span className="flex-1 min-w-0 truncate text-[13px]" style={{ color: file || existing ? "var(--foreground)" : "var(--muted-foreground)" }}>
        {name}
      </span>
      {existing && !file && <span className="text-[11px] font-semibold flex-shrink-0" style={{ color: "#10b981" }}>Attached</span>}
      <button type="button" onClick={() => (file ? onChange(null) : inputRef.current?.click())}
        className="text-[12px] font-semibold px-2 py-0.5 rounded-md flex-shrink-0"
        style={{ background: "var(--card)", border: "1px solid var(--border)", color: file ? "#ef4444" : "var(--foreground)" }}>
        {file ? "Remove" : existing ? "Replace" : "Choose"}
      </button>
      <input ref={inputRef} type="file" className="hidden"
        accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png"
        onChange={(e) => { onChange(e.target.files?.[0] ?? null); e.target.value = ""; }} />
    </div>
  );
}

export function SettleDialog({ citation, summary, onClose, onDone }) {
  const [ticket, setTicket] = useState(citation.ticket_id || "");
  const [ticketPhoto, setTicketPhoto] = useState(null);
  const [amount, setAmount] = useState("");
  const [orNumber, setOrNumber] = useState("");
  const [proof, setProof] = useState(null);
  const [area, setArea] = useState("");
  const [evidence, setEvidence] = useState(null);
  const [hours, setHours] = useState("");
  const [remarks, setRemarks] = useState("");
  const [report, setReport] = useState(null);
  const existingReport = citation.attachments?.report ?? null;
  const [step, setStep] = useState("form"); // "form" -> "review"
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState("");

  // An error goes away as soon as the user starts putting it right.
  const clear = (key) => setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));

  const check = () => {
    const e = {};
    if (!ticket.trim()) e.ticket_id = "Enter the ticket number";
    if (!(Number(amount) > 0)) e.amount = "Enter the amount";
    if (!orNumber.trim()) e.or_number = "Enter the receipt number";
    if (!evidence) e.evidence_image = "Add an evidence image";
    if (hours.trim() && !/^[1-9]\d*$/.test(hours.trim())) e.hours = "Whole number above 0";
    setErrors(e);
    if (Object.keys(e).length) return;
    setFailure("");
    setStep("review");
  };

  const submit = async () => {
    setConfirming(false);
    const form = new FormData();
    form.append("ticket_id", ticket.trim());
    if (ticketPhoto) form.append("ticket_photo", ticketPhoto);
    form.append("amount", amount);
    form.append("or_number", orNumber.trim());
    if (proof) form.append("proof", proof);
    if (area.trim()) form.append("area_cleaned", area.trim());
    form.append("evidence_image", evidence);
    if (hours.trim()) form.append("hours", hours.trim());
    if (remarks.trim()) form.append("remarks", remarks.trim());
    setSaving(true);
    setFailure("");
    try {
      let result = await settleCitation(citation.id, form);
      // The record is settled by now; a report that will not upload must not
      // undo that, so it is attached on its own and can be retried from the card.
      if (report) {
        try { result = await attachReport(citation.id, report); } catch { /* settled; attach again from the card */ }
      }
      onDone(result);
    } catch (err) {
      // The server names the field it refused (a ticket number already in use,
      // for one): put that under the field rather than in a banner.
      const fieldErrors = {};
      for (const k of ["ticket_id", "amount", "or_number", "evidence_image", "hours"]) {
        if (err.data?.[k]) fieldErrors[k] = [].concat(err.data[k])[0];
      }
      if (Object.keys(fieldErrors).length) { setErrors(fieldErrors); setStep("form"); }
      else setFailure(err.message || "Could not settle this record.");
    } finally {
      setSaving(false);
    }
  };

  const Icon = summary?.Icon;
  return (
    <Shell title="Settle Record" subtitle={step === "form" ? "Payment and community service are both required." : "Check everything below. Nothing is saved until you mark it as settled."}
      onClose={saving ? () => {} : onClose}
      footer={step === "form" ? <>
        <span className="flex items-center gap-1.5 text-[12px] mr-auto" style={{ color: "var(--muted-foreground)" }}>
          <Lock size={12} /> Images are visible to administrators only
        </span>
        <button onClick={onClose} disabled={saving} className="px-4 py-2 rounded-lg text-[14px] font-medium"
          style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>Cancel</button>
        <button onClick={check} className="px-4 py-2 rounded-lg text-[14px] font-semibold"
          style={{ background: "#10b981", color: "#fff" }}>Check details</button>
      </> : <>
        <span className="mr-auto" />
        <button onClick={() => setStep("form")} disabled={saving} className="px-4 py-2 rounded-lg text-[14px] font-medium"
          style={{ background: "var(--secondary)", color: "var(--foreground)", border: "1px solid var(--border)" }}>Edit details</button>
        <button onClick={() => setConfirming(true)} disabled={saving} className="px-4 py-2 rounded-lg text-[14px] font-semibold flex items-center gap-1.5"
          style={{ background: "#10b981", color: "#fff", opacity: saving ? 0.7 : 1 }}>
          {saving && <Loader2 size={13} className="animate-spin" />} Mark as settled
        </button>
      </>}>
      {summary && (
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl" style={{ background: "var(--secondary)", border: "1px solid var(--border)" }}>
          {Icon && <div className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: "var(--card)" }}><Icon size={16} style={{ color: summary.color }} /></div>}
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold truncate" style={{ color: "var(--foreground)" }}>{summary.name}</div>
            <div className="text-[12px] truncate" style={{ color: "var(--muted-foreground)" }}>
              {[summary.typeLabel, summary.location, summary.date].filter(Boolean).join(" · ")}
            </div>
          </div>
          <span className="text-[12px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0"
            style={{ background: "rgba(239,68,68,0.12)", color: "#ef4444" }}>Open</span>
        </div>
      )}

      {step === "review" && (
        <>
          <Section icon={Ticket} title="Ticket">
            <ReviewBody file={ticketPhoto}>
              <ReviewRow label="Ticket no.">{ticket.trim()}</ReviewRow>
              <ReviewRow label="Photo of ticket">{ticketPhoto ? ticketPhoto.name : citation.attachments?.ticket_photo ? "Already attached" : ""}</ReviewRow>
            </ReviewBody>
          </Section>
          <Section icon={Wallet} title="Payment">
            <ReviewBody file={proof}>
              <ReviewRow label="Amount paid">{peso(amount)}</ReviewRow>
              <ReviewRow label="Receipt number">{orNumber.trim()}</ReviewRow>
              <ReviewRow label="Proof of payment">{proof ? proof.name : ""}</ReviewRow>
            </ReviewBody>
          </Section>
          <Section icon={Leaf} title="Community service">
            <ReviewBody file={evidence}>
              <ReviewRow label="Area cleaned">{area.trim()}</ReviewRow>
              <ReviewRow label="Hours completed">{hours.trim()}</ReviewRow>
              <ReviewRow label="Evidence image">{evidence ? evidence.name : ""}</ReviewRow>
            </ReviewBody>
          </Section>
          <Section icon={FileText} title="Report and remarks">
            <ReviewRow label="Report">
              {report ? `${report.name} \u00b7 ${fileSize(report.size)}`
                : existingReport ? `${existingReport.name} \u00b7 ${fileSize(existingReport.size)} (already attached)` : ""}
            </ReviewRow>
            <ReviewRow label="Remarks">{remarks.trim()}</ReviewRow>
          </Section>
        </>
      )}

      {step === "form" && <>
      <Section icon={Ticket} title="Ticket">
        <Field label="Ticket no." required error={errors.ticket_id}>
          <input value={ticket} onChange={(e) => { setTicket(e.target.value); clear("ticket_id"); }} maxLength={60}
            className="w-full px-3 rounded-lg text-[14px] outline-none"
            style={{ ...inputStyle, fontFamily: "'DM Mono', monospace", borderColor: errors.ticket_id ? "#ef4444" : "var(--border)" }} />
        </Field>
        <Field label="Photo of ticket">
          <ImagePick file={ticketPhoto} onChange={setTicketPhoto} label="Photo of ticket"
            existing={citation.attachments?.ticket_photo ? { citationId: citation.id, kind: "ticket" } : null} />
        </Field>
      </Section>

      <Section icon={Wallet} title="Payment">
        <Field label="Amount paid (₱)" required error={errors.amount}>
          <input type="number" min="0" step="0.01" value={amount}
            onChange={(e) => { setAmount(e.target.value); clear("amount"); }}
            className="w-full px-3 rounded-lg text-[14px] outline-none"
            style={{ ...inputStyle, borderColor: errors.amount ? "#ef4444" : "var(--border)" }} />
        </Field>
        <Field label="Receipt number" required error={errors.or_number}>
          <input value={orNumber} onChange={(e) => { setOrNumber(e.target.value); clear("or_number"); }} maxLength={50}
            className="w-full px-3 rounded-lg text-[14px] outline-none"
            style={{ ...inputStyle, borderColor: errors.or_number ? "#ef4444" : "var(--border)" }} />
        </Field>
        <Field label="Proof of payment image">
          <ImagePick file={proof} onChange={setProof} label="Proof of payment" />
        </Field>
      </Section>

      <Section icon={Leaf} title="Community service">
        <Field label="Area cleaned">
          <input value={area} onChange={(e) => setArea(e.target.value)} maxLength={200}
            placeholder="Assigned area, e.g. Purok 3 plaza"
            className="w-full px-3 rounded-lg text-[14px] outline-none" style={inputStyle} />
        </Field>
        <Field label="Evidence image (JPG or PNG)" required error={errors.evidence_image}>
          <ImagePick file={evidence} onChange={(f) => { setEvidence(f); clear("evidence_image"); }}
            invalid={!!errors.evidence_image} label="Community service evidence" />
        </Field>
        <Field label="Hours completed" error={errors.hours}>
          <input type="number" min="1" step="1" value={hours}
            onChange={(e) => { setHours(e.target.value); clear("hours"); }}
            className="w-full px-3 rounded-lg text-[14px] outline-none"
            style={{ ...inputStyle, borderColor: errors.hours ? "#ef4444" : "var(--border)" }} />
        </Field>
      </Section>

      <Field label={existingReport ? "Report" : "Report (optional)"}>
        <FilePick file={report} existing={existingReport} onChange={setReport} label="Report" />
      </Field>

      <Field label="Remarks (optional)">
        <textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2}
          className="w-full px-3 py-2 rounded-lg text-[14px] outline-none resize-none"
          style={{ ...inputStyle, height: "auto" }} />
      </Field>

      </>}

      <ConfirmDialog open={confirming} title="Mark this record as settled?"
        body="It moves to History. You can reopen it later with a reason."
        confirmLabel="Yes, mark as settled" cancelLabel="No, go back" tone="#10b981"
        onConfirm={submit} onCancel={() => setConfirming(false)} />

      {failure && <div className="text-[13px] px-3 py-2 rounded-lg" style={{ color: "#ef4444", background: "rgba(239,68,68,0.1)" }}>{failure}</div>}
    </Shell>
  );
}

const REASON_MAX = 300;

export function ReopenDialog({ citation, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    if (!reason.trim()) { setError("Say why it is being reopened."); return; }
    if (reason.trim().length > REASON_MAX) { setError(`Keep it to ${REASON_MAX} characters.`); return; }
    setSaving(true);
    setError("");
    try {
      onDone(await reopenCitation(citation.id, reason.trim()));
    } catch (err) {
      setError(err.message || "Could not reopen this record.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Shell title="Reopen this record?" onClose={saving ? () => {} : onClose}
      footer={<>
        <span className="mr-auto" />
        <button onClick={onClose} disabled={saving} className="px-4 py-2 rounded-lg text-[14px] font-medium"
          style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>Cancel</button>
        <button onClick={submit} disabled={saving} className="px-4 py-2 rounded-lg text-[14px] font-semibold flex items-center gap-1.5"
          style={{ background: "#f59e0b", color: "#0c0f16", opacity: saving ? 0.7 : 1 }}>
          {saving && <Loader2 size={13} className="animate-spin" />} Reopen
        </button>
      </>}>
      <p className="text-[14px]" style={{ color: "var(--muted-foreground)" }}>
        It goes back to Open records. What it was settled with stays in its history.
      </p>
      <Field label="Reason" error={error}>
        <textarea value={reason} onChange={(e) => { setReason(e.target.value); setError(""); }} rows={3} maxLength={REASON_MAX}
          className="w-full px-3 py-2 rounded-lg text-[14px] outline-none resize-none"
          style={{ ...inputStyle, height: "auto" }} />
        <span className="block text-[12px] mt-1 text-right" style={{ color: "var(--muted-foreground)" }}>{reason.length}/{REASON_MAX}</span>
      </Field>
    </Shell>
  );
}

// A private image on a record, fetched with the account's own credentials as a
// blob (it is not served from any public URL). Click to enlarge.
export function ProofThumb({ citationId, kind = "proof", eventId, label = "Image", size = 56, caption }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let made = null;
    getCitationFileBlob(citationId, kind, eventId)
      .then((blob) => { if (!cancelled) { made = URL.createObjectURL(blob); setUrl(made); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (made) URL.revokeObjectURL(made); };
  }, [citationId, kind, eventId]);
  if (failed) return null;
  const box = { width: size, height: size };
  const captionEl = caption ? <div className="text-[12px] mt-1 text-center" style={{ color: "var(--muted-foreground)", width: size }}>{caption}</div> : null;
  if (!url) return <div><div className="rounded-lg flex items-center justify-center" style={{ ...box, background: "var(--secondary)" }}><Loader2 size={14} className="animate-spin" style={{ color: "var(--muted-foreground)" }} /></div>{captionEl}</div>;
  return (
    <>
      <div className="flex-shrink-0">
        <button type="button" onClick={() => setBig(true)} title={label} className="relative rounded-lg overflow-hidden block"
          style={{ ...box, border: "1px solid var(--border)" }}>
          <img src={url} alt={label} className="h-full w-full object-cover" />
          <Receipt size={11} className="absolute bottom-0.5 right-0.5" style={{ color: "#fff", filter: "drop-shadow(0 0 2px #000)" }} />
        </button>
        {captionEl}
      </div>
      {big && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-6" style={{ background: "rgba(0,0,0,0.8)" }} onClick={() => setBig(false)}>
          <img src={url} alt={label} className="max-h-full max-w-full rounded-lg" />
        </div>
      )}
    </>
  );
}

