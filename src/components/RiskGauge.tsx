import { memo } from "react";
import { motion } from "motion/react";
import NumberFlow, { usePrefersReducedMotion } from "@number-flow/react";

export function Counter({ value }: { value: number }) {
  return (
    <>
      <span className="sr-only">{value}</span>
      <NumberFlow aria-hidden="true" value={value} locales="en-US" respectMotionPreference />
    </>
  );
}

// The ridges are decorative. Only the foreground dial represents scan data.
export const Landscape = memo(function Landscape() {
  const ridges = [
    { path: "M-30 44C95 8 159 155 308 100S493 48 650 121", base: "#257869", edge: "#acdfb4", dy: 0.5, tilt: 0.2 },
    { path: "M-30 119C116 151 242 211 411 127S557 42 650 64", base: "#005245", edge: "#69d5ab", dy: 0.75, tilt: -0.22 },
    { path: "M-30 72C126 66 180 208 352 169S532 108 650 146", base: "#003c37", edge: "#27c49b", dy: 0.5, tilt: 0.34 },
    { path: "M-30 197C128 234 244 108 406 175S543 201 650 126", base: "#002b2a", edge: "#16a682", dy: 0.85, tilt: -0.14 },
    { path: "M-30 255C129 263 161 195 271 214S455 255 650 174", base: "#042724", edge: "#057960", dy: 0.5, tilt: -0.12 },
  ];
  return (
    <svg className="landscape" viewBox="0 0 620 250" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x2="1" y2="0.45">
          <stop stopColor="#03493e" />
          <stop offset=".48" stopColor="#56aea0" />
          <stop offset=".86" stopColor="#fad698" />
          <stop offset="1" stopColor="#ffac69" />
        </linearGradient>
        <radialGradient id="sun">
          <stop stopColor="#fffde0" />
          <stop offset=".23" stopColor="#fff9c4" />
          <stop offset="1" stopColor="#ffecae" stopOpacity="0" />
        </radialGradient>
        <filter id="grain">
          <feTurbulence baseFrequency=".74" numOctaves="3" stitchTiles="stitch" />
        </filter>
      </defs>
      <rect width="620" height="250" fill="url(#sky)" />
      <circle cx="497" cy="59" r="104" fill="url(#sun)" />
      {ridges.map(({ path, base, edge, dy, tilt }, i) => (
        <g key={i}>
          <defs>
            <linearGradient id={`hill-${i}`} x1="0" x2=".15" y1="0" y2=".75">
              <stop stopColor={edge} />
              <stop offset=".44" stopColor={base} />
              <stop offset="1" stopColor="#001e1e" />
            </linearGradient>
            <path id={`ridge-${i}`} d={path} />
          </defs>
          <path d={path + "V300H-30Z"} fill={`url(#hill-${i})`} />
          <g fill="none" stroke="#b8ffe4" strokeWidth=".72">
            {Array.from({ length: 46 }, (_, j) => (
              <use key={j} href={`#ridge-${i}`} opacity={0.48 * (1 - j / 46) ** 2}
                transform={`translate(0 ${j * (1.1 + dy)}) skewY(${j * tilt / 4})`} />
            ))}
          </g>
        </g>
      ))}
      <rect width="620" height="250" filter="url(#grain)" opacity=".14" style={{ mixBlendMode: "overlay" }} />
    </svg>
  );
});

function Shield() {
  return (
    <svg className="dial-shield" viewBox="0 0 64 70" aria-hidden="true">
      <defs>
        <linearGradient id="enamel" x1="0" x2=".7" y1="0" y2="1">
          <stop stopColor="#63e6b3" />
          <stop offset=".35" stopColor="#00a87d" />
          <stop offset="1" stopColor="#004536" />
        </linearGradient>
      </defs>
      <path d="M32 3Q46 11 60 13V33Q60 54 32 67Q4 54 4 33V13Q18 11 32 3Z"
        fill="url(#enamel)" stroke="#00765b" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M32 6Q46 14 57 15V33Q57 52 32 64Q7 52 7 33V15Q18 14 32 6Z" fill="none" stroke="#c2ffea" opacity=".55" />
      <path d="M32 6V64Q57 52 57 33V15Q46 14 32 6Z" fill="#002a25" opacity=".13" />
      <path d="M29 35a6.5 6.5 0 1 1 6 0l1.2 10h-8.4Z" fill="white" />
    </svg>
  );
}

export function RiskGauge({ score, status, decision }: { score?: number; status?: string; decision?: string }) {
  const reduce = usePrefersReducedMotion();
  const value = score === undefined ? undefined : Math.min(100, Math.max(0, score));
  return (
    <div className="dial" data-testid={status ? undefined : "risk-gauge"}>
      <svg viewBox="0 0 200 200" aria-hidden="true" className="dial-face">
        {Array.from({ length: 100 }, (_, i) => (
          <path key={i} d={i % 5 === 0 ? "M100 6v9" : "M100 6v5"}
            transform={`rotate(${i * 3.6} 100 100)`}
            stroke={i % 5 === 0 ? "#547266" : "#94a9a2"} strokeWidth={i % 5 === 0 ? 1.6 : 1} />
        ))}
        <circle cx="100" cy="100" r="77" fill="none" stroke="#e0eae4" strokeWidth="9" />
        {value === undefined ? (
          <circle cx="100" cy="23" r="5" fill="#e87f45" />
        ) : (
          <motion.circle cx="100" cy="100" r="77" fill="none" stroke={decision === "block" ? "#d84a2e" : "#00846a"}
            strokeWidth="9" strokeLinecap="round" transform="rotate(-90 100 100)"
            initial={reduce ? false : { pathLength: 0 }}
            animate={{ pathLength: value / 100, opacity: value === 0 ? 0 : 1 }}
            transition={{ duration: reduce ? 0 : 0.8, ease: "easeOut" }} />
        )}
      </svg>
      <div className="dial-core">
        {value === undefined ? (
          <><Shield /><span>{status}</span></>
        ) : (
          <>
            <motion.strong initial={reduce ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
              transition={{ duration: reduce ? 0 : 0.45 }}>
              <Counter value={value} />
            </motion.strong>
            <span>Risk <span className="sr-only">score </span>/ 100</span>
          </>
        )}
      </div>
    </div>
  );
}
