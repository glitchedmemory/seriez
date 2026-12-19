import type { CSSProperties } from "react";

/* Pure-CSS snowfall overlay, adapted from Lea Verou's "Cicada snowflakes".
   No JS runs after render: each flake is one empty <span>, animated with
   transform/opacity only, so the whole effect lives on the compositor. */

const FLAKE_COUNT = 40;

// Deterministic pseudo-random so server and client render identical markup.
function seeded(i: number): number {
  const x = Math.sin((i + 1) * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

export default function Snowfall() {
  return (
    <div className="seriez-snow" aria-hidden="true">
      {Array.from({ length: FLAKE_COUNT }, (_, i) => {
        const r1 = seeded(i);
        const r2 = seeded(i + 100);
        const r3 = seeded(i + 200);
        const r4 = seeded(i + 300);
        const r5 = seeded(i + 400);
        const style = {
          left: `${(r1 * 100).toFixed(2)}%`,
          "--s": r2.toFixed(3),
          "--d": `${(8 + r3 * 10).toFixed(2)}s`,
          "--delay": `-${(r4 * 18).toFixed(2)}s`,
          "--o": (0.35 + r5 * 0.55).toFixed(2),
          "--dx1": `${((r2 - 0.5) * 120).toFixed(1)}px`,
          "--dx2": `${((r5 - 0.5) * 120).toFixed(1)}px`,
        } as CSSProperties;
        return <span key={i} style={style} />;
      })}
    </div>
  );
}
