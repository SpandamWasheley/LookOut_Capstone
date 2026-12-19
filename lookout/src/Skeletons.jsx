// Placeholder rows shown while a page's first fetch is in flight, so a list
// never flashes "No records found" before its data has had a chance to arrive.
// A soft light sweeps across every bar, the way a feed loads on Facebook.
const SHIMMER_CSS = `
@keyframes lookout-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
.lookout-sk { background: linear-gradient(90deg, var(--secondary) 25%, color-mix(in srgb, var(--secondary) 55%, var(--card)) 50%, var(--secondary) 75%); background-size: 200% 100%; animation: lookout-shimmer 1.6s ease-in-out infinite; }
`;

const Bar = ({ w, h = 10, round = 999, style }) => (
  <div className="lookout-sk" style={{ width: w, height: h, borderRadius: round, ...style }} />
);

// One card: avatar, two text lines, a footer of pills, and one pill on the right.
export function SkeletonCards({ count = 4, label = "Loading", compact = false }) {
  return (
    <div aria-busy="true" aria-label={label} className="flex flex-col gap-3">
      <style>{SHIMMER_CSS}</style>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className={`rounded-xl flex items-center gap-4 ${compact ? "px-3 py-2.5" : "p-4"}`}
          style={{ background: "var(--card)", border: "1px solid var(--border)", opacity: 1 - i * 0.12 }}>
          <Bar w={compact ? 34 : 44} h={compact ? 34 : 44} round={999} style={{ flexShrink: 0 }} />
          <div className="flex-1 min-w-0 flex flex-col gap-2.5">
            <Bar w="44%" h={11} />
            <Bar w="30%" h={9} />
            {!compact && <div className="flex gap-3 mt-1"><Bar w={70} h={9} /><Bar w={70} h={9} /><Bar w={70} h={9} /></div>}
          </div>
          <Bar w={compact ? 52 : 84} h={compact ? 22 : 26} round={8} style={{ flexShrink: 0 }} />
        </div>
      ))}
    </div>
  );
}

// Table-shaped rows for list pages that draw a header row of their own.
export function SkeletonTableRows({ count = 6, label = "Loading" }) {
  return (
    <div aria-busy="true" aria-label={label} style={{ background: "var(--card)" }}>
      <style>{SHIMMER_CSS}</style>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-4"
          style={{ borderBottom: "1px solid var(--border)", opacity: 1 - i * 0.1 }}>
          <Bar w={38} h={38} round={999} style={{ flexShrink: 0 }} />
          <div className="flex flex-col gap-2" style={{ width: "22%" }}><Bar w="70%" h={11} /><Bar w="45%" h={9} /></div>
          <Bar w="28%" h={10} />
          <Bar w="12%" h={10} style={{ marginLeft: "auto" }} />
          <Bar w={90} h={24} round={8} />
        </div>
      ))}
    </div>
  );
}
