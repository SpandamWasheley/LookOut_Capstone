// One place that turns an API alert into what the web UI uses, so the Violations tab, the
// Records page, the Overview watchlist and the alert modal can never disagree.
//
// Spec v6: the official status (Monitoring / Possible / Likely) comes only from the system
// indicators; the AI checker's context and suggested status are shown beside it and never
// change it. `aiContext` is computed by the backend on every read.

export function mapAlert(raw) {
  return {
    id: raw.code,
    dbId: raw.id,
    type: raw.type,
    status: raw.status,
    camera: raw.camera,
    cameraZone: raw.camera_zone,
    // Where the camera is (typed in Live Feeds).
    cameraAddress: raw.camera_address ?? "",
    timestamp: raw.timestamp,
    lastSeenAt: raw.last_seen_at,
    description: raw.description,
    imageUrl: raw.image_url,
    videoUrl: raw.video_url,
    rawVideoUrl: raw.raw_video_url,
    // Unblurred originals: present only for an administrator, and only where kept.
    originalVideoUrl: raw.original_video_url || "",
    originalRawVideoUrl: raw.original_raw_video_url || "",
    // Improper disposal only: who was beside the rubbish as it appeared.
    // `suspectStatus` is "person" | "carrier" | "none" — "none" is recorded
    // deliberately, so the card can say nothing was captured instead of
    // leaving a gap that reads as a broken image.
    suspectImageUrl: raw.suspect_image_url || "",
    suspectStatus: raw.suspect_status || "",
    // Illegal parking only: a crop of the one vehicle this alert fired for,
    // so a busy frame with several vehicles the same colour doesn't leave a
    // reviewer guessing which box it was.
    flaggedVehicleImageUrl: raw.flagged_vehicle_image_url || "",
    // Improper disposal only: the exact crop handed to the zero-shot bag
    // check (YOLO-World) for the verdict Object confidence is built from.
    objectCropImageUrl: raw.object_crop_image_url || "",
    // When the owner walked off, and where this sits in an uploaded clip
    // (`timestamp` is wall clock, which on a clip is not the same thing).
    ownerLeftAt: raw.owner_left_at ?? null,
    footageOffset: raw.footage_offset ?? null,
    // Seconds into the RAW evidence clip where the detector fired — what the
    // player's marker points at. Distinct from footageOffset, which is a
    // position in the original uploaded video, not in the clip cut out of it.
    // Null where there is nothing to mark: a live source's raw clip (and the
    // annotated clip) are pre-roll buffers whose last frame IS the detection.
    clipOffset: raw.clip_offset ?? null,
    // The same, for the annotated clip — a different length, so a different
    // number. Marking the raw clip's moment on the annotated one would point
    // at the wrong frame.
    annotatedOffset: raw.annotated_offset ?? null,
    officersAssignedIds: raw.officers_assigned ?? [],
    officersAssignedNames: raw.officers_assigned_names ?? [],
    // Set when the officer who was on this alert asked off it and nobody has
    // been assigned since — distinct from a plain "Unassigned" alert nobody
    // has ever touched. Cleared server-side the moment anyone is assigned.
    needsReassignment: !!raw.needs_reassignment,
    suspect: raw.suspect,
    notes: raw.notes,
    // The official status: stored level + its display name (Monitoring / Possible / Likely).
    // This is what every badge shows — the live truth, which can fall as well as rise.
    level: raw.level,
    levelLabel: raw.level_label || "",
    // The HIGHEST status this event ever reached. Decides WHERE it is listed, never
    // what it is badged as: an event that reached Possible and faded back to
    // Monitoring stays in Potential Violations, still showing "Monitoring".
    peakLevel: raw.peak_level || "",
    peakLevelLabel: raw.peak_level_label || "",
    // What the OBJECT DETECTOR was sure of (not a violation likelihood).
    objectConfidence: raw.object_confidence,
    // The evidence the tanod reads instead of a score.
    checklist: raw.cues?.checklist ?? null,
    cues: raw.cues,
    // The AI checker's cards: badge, observations, checklist, suggested status.
    aiContext: raw.ai_context ?? null,
    // Closing details (dismissed / resolved banner) and the event timeline.
    citationIssued: !!raw.citation_issued,
    timeline: raw.timeline ?? [],
    // "live" | "recorded" (uploaded clip with a Recorded-at time) | "processed" (uploaded clip, no time given)
    timeSource: raw.time_source ?? "live",
    reviewedBy: raw.reviewed_by_name,
    reviewedById: raw.reviewed_by ?? null,
    reviewedAt: raw.reviewed_at,
    // The dispatcher/admin who assigned officers_assigned — "" when nobody
    // currently owns the assignment (never assigned, or cleared by a
    // reassignment request).
    assignedById: raw.assigned_by ?? null,
    assignedByName: raw.assigned_by_name || "",
    // WHEN assigned_by was set — its own timestamp, never reviewedAt (an
    // officer who resolves their own assignment reviews it at a different
    // moment than when they were assigned).
    assignedAt: raw.assigned_at ?? null,
    // True when whoever reviewed (resolved/dismissed) this is also one of
    // the assigned officers — the officer closed out their own assignment,
    // not a dispatcher acting on it. Records uses this to show "Assigned by
    // {dispatcher}" instead of a "Reviewed by {officer}" that would just
    // repeat the Officer column back.
    reviewedByIsAssignedOfficer: !!raw.reviewed_by_is_assigned_officer,
  };
}

// Status colours: amber for Possible, red for Likely, a quiet blue-grey for Monitoring.
export const LEVEL_COLORS = {
  Likely: "#dc2626",
  Possible: "#f59e0b",
  Monitoring: "#64748b",
};

export function levelColor(label) {
  return LEVEL_COLORS[label] || "var(--muted-foreground)";
}
