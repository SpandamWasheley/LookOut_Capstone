import { useEffect, useState } from "react";
import { X, Download, Loader2, FileText } from "lucide-react";
import { getCitationFileBlob } from "./api";

// Preview of the report attached to a record, without leaving LookOut.
//   PDF   -> the browser's own viewer, in a frame
//   image -> shown as is
//   Word  -> converted to HTML in the browser (mammoth) and shown in a SANDBOXED
//            frame with scripts off, so nothing inside a document can run.
// The Word preview is a reading view: headings, paragraphs, lists, tables and
// pictures come through, page layout and fancy formatting do not. Download
// gives the original file.
function kindOf(name) {
  const n = (name || "").toLowerCase();
  if (n.endsWith(".pdf")) return "pdf";
  if (n.endsWith(".docx")) return "docx";
  return "image";
}

const DOC_CSS = `
  body{font-family:Georgia,'Times New Roman',serif;font-size:15px;line-height:1.55;color:#1a1a1a;margin:24px auto;max-width:720px;padding:0 20px}
  table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #bbb;padding:4px 8px}
  img{max-width:100%}h1,h2,h3{line-height:1.25}
`;

export function ReportPreview({ citationId, name, onClose }) {
  const kind = kindOf(name);
  const [state, setState] = useState({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    let objectUrl = null;
    (async () => {
      try {
        const blob = await getCitationFileBlob(citationId, "report");
        if (cancelled) return;
        if (kind === "docx") {
          // Loaded only when a Word file is opened, so it is not in the page's first download.
          const mod = await import("mammoth/mammoth.browser");
          const mammoth = mod.default ?? mod;
          const result = await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() });
          if (cancelled) return;
          setState({ status: "ready", html: result.value, blob });
        } else {
          objectUrl = URL.createObjectURL(blob);
          setState({ status: "ready", url: objectUrl, blob });
        }
      } catch {
        if (!cancelled) setState({ status: "error" });
      }
    })();
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [citationId, kind]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const download = () => {
    if (!state.blob) return;
    const url = URL.createObjectURL(state.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "report";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label="Report preview" className="w-full flex flex-col rounded-2xl shadow-2xl overflow-hidden"
        style={{ maxWidth: 860, height: "90vh", background: "var(--card)", border: "1px solid var(--border)" }}>
        <div className="flex items-center gap-3 px-5 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
          <FileText size={16} style={{ color: "var(--muted-foreground)" }} className="flex-shrink-0" />
          <div className="min-w-0 flex-1 truncate text-[14px] font-semibold" style={{ color: "var(--foreground)" }}>{name}</div>
          <button onClick={download} disabled={!state.blob} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] font-medium"
            style={{ color: "var(--foreground)", border: "1px solid var(--border)", background: "var(--secondary)", opacity: state.blob ? 1 : 0.5 }}>
            <Download size={13} /> Download
          </button>
          <button onClick={onClose} aria-label="Close preview" className="p-1.5 rounded-lg"
            style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}><X size={14} /></button>
        </div>
        <div className="flex-1 min-h-0 flex items-center justify-center" style={{ background: kind === "docx" ? "#fff" : "var(--secondary)" }}>
          {state.status === "loading" && <Loader2 size={24} className="animate-spin" style={{ color: "var(--muted-foreground)" }} />}
          {state.status === "error" && (
            <div className="text-[14px] text-center px-6" style={{ color: "var(--muted-foreground)" }}>
              This file could not be previewed. Try Download instead.
            </div>
          )}
          {state.status === "ready" && kind === "pdf" && <iframe title="Report" src={state.url} className="w-full h-full border-0" />}
          {state.status === "ready" && kind === "image" && <img src={state.url} alt="Report" className="max-w-full max-h-full object-contain" />}
          {state.status === "ready" && kind === "docx" && (
            <iframe title="Report" sandbox="" className="w-full h-full border-0"
              srcDoc={`<!doctype html><meta charset="utf-8"><style>${DOC_CSS}</style>${state.html || "<p>This document has no readable text.</p>"}`} />
          )}
        </div>
      </div>
    </div>
  );
}
