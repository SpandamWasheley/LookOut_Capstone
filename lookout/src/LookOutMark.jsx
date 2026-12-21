/**
 * The LookOut mark: the same logo the officer app uses (a camera lens ringed
 * by a speech-bubble outline), on a rounded tile.
 *
 * Light mode: off-white tile (the input-field colour), teal mark. Dark mode: deep teal tile, white mark
 * (`--brand-tile`). `radius` is a
 * fraction of the box rather than pixels, so the corner stays proportional
 * from the 28px sidebar mark to the 80px one on the login panel.
 */

/** The mark alone: LookOut teal in light mode, white in dark. */
export function LookOutEye({ size = 24, className = "", style = {} }) {
  const common = { width: size, height: size, alt: "", "aria-hidden": true, draggable: false, style: { transform: "translate(1.06%, -1.1%)", ...style } };
  return (
    <>
      <img src="/logo-mark.png" className={`dark:hidden ${className}`} {...common} />
      <img src="/logo-mark-white.png" className={`hidden dark:block ${className}`} {...common} />
    </>
  );
}

export function LookOutMark({ size = 32, radius = 0.3, className = "", style = {} }) {
  return (
    <div
      className={`flex items-center justify-center flex-shrink-0 ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: size * radius,
        background: "var(--brand-tile)",
        boxShadow: "inset 0 0 0 1px var(--brand-tile-ring)",
        ...style,
      }}
      role="img"
      aria-label="LookOut"
    >
      <LookOutEye size={size * 0.62} />
    </div>
  );
}
