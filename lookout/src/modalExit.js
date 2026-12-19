// A closing animation for every dialog, toast and dropdown, without touching
// any of them.
//
// React removes a closed dialog from the page in one call, so there is no
// moment to fade it. This wraps that one call: when the node being removed is
// one of the things below, a still copy is left in its place, fades out over
// ~320ms (see .lk-ghost in index.css) and then goes. The real one is removed
// immediately, exactly as before, so no state, focus or timing changes — the
// copy is only paint, and cannot be clicked.
//
// Video and canvas contents are copied across as a still frame. The one case
// that is skipped is the OS asking for reduced motion.
const TARGETS = [
  ".fixed.inset-0.items-center.justify-center", // every dialog
  ".fixed.rounded-xl",                          // toasts
  ".absolute.rounded-xl.shadow-2xl",            // dropdown / bell panels
  "[data-exit]",                                // banners that opt in
].join(",");
const GHOST_MS = 340;

// The clone has blank <canvas> and no picture in <video>: repaint them.
function stillFrames(original, ghost) {
  const from = original.querySelectorAll("video, canvas");
  const to = ghost.querySelectorAll("video, canvas");
  from.forEach((src, i) => {
    const dst = to[i];
    if (!dst) return;
    try {
      const w = src.videoWidth || src.width;
      const h = src.videoHeight || src.height;
      if (!w || !h) return;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.className = dst.className;
      c.style.cssText = dst.style.cssText;
      c.getContext("2d").drawImage(src, 0, 0, w, h);
      dst.replaceWith(c);
    } catch {
      // A cross-origin frame cannot be read back: the copy stays blank.
    }
  });
}

export function installModalExit() {
  if (typeof window === "undefined" || Node.prototype.removeChild.__lookoutExit) return;
  const original = Node.prototype.removeChild;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");

  function removeChild(child) {
    try {
      if (
        child instanceof HTMLElement &&
        !reduced?.matches &&
        child.isConnected &&
        !child.classList.contains("lk-ghost") &&
        child.matches(TARGETS)
      ) {
        const ghost = child.cloneNode(true);
        ghost.classList.add("lk-ghost");
        ghost.setAttribute("aria-hidden", "true");
        ghost.removeAttribute("id");
        stillFrames(child, ghost);
        this.insertBefore(ghost, child);
        setTimeout(() => ghost.remove(), GHOST_MS);
      }
    } catch {
      // Never let a cosmetic copy get in the way of the real removal.
    }
    return original.call(this, child);
  }
  removeChild.__lookoutExit = true;
  Node.prototype.removeChild = removeChild;
}
