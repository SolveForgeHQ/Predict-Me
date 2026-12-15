"use client";

/**
 * SpinWheel.tsx
 *
 * SVG prize wheel built from the real slot config returned by GET /spin/config.
 * Slices are proportional to slot count. Colour-coded by prize tier.
 * The `rotation` prop drives a CSS transform so the parent controls animation.
 */

import type { SpinSlot } from "@/lib/spin";

// ── Colour palette per prize tier ────────────────────────────

const TIER_COLORS: Record<number, { fill: string; text: string }> = {
  5:   { fill: "#1E2D3D", text: "#4A9ECC" },
  10:  { fill: "#1E3A2A", text: "#00C47A" },
  25:  { fill: "#2D2A1A", text: "#D4A017" },
  50:  { fill: "#2D1E2A", text: "#C46AAC" },
  100: { fill: "#2D1A1A", text: "#FF6B6B" },
};

function colorFor(pts: number) {
  return TIER_COLORS[pts] ?? { fill: "#1E2435", text: "#8B93A7" };
}

// ── Maths helpers ─────────────────────────────────────────────

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function slicePath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
): string {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return [
    `M ${cx} ${cy}`,
    `L ${start.x} ${start.y}`,
    `A ${r} ${r} 0 ${largeArc} 1 ${end.x} ${end.y}`,
    "Z",
  ].join(" ");
}

// ── Props ─────────────────────────────────────────────────────

interface SpinWheelProps {
  slots: SpinSlot[];
  /** Current rotation in degrees (driven by parent for animation). */
  rotation: number;
  size?: number;
}

// ── Component ─────────────────────────────────────────────────

export default function SpinWheel({ slots, rotation, size = 260 }: SpinWheelProps) {
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 4;

  // Build flat prize array in the same order as the backend SPIN_PRIZES
  const prizes: number[] = slots.flatMap(({ points, count }) =>
    Array<number>(count).fill(points)
  );
  const total = prizes.length;
  const sliceDeg = 360 / total;

  return (
    <div
      style={{
        width: size,
        height: size,
        position: "relative",
        // Centre the pointer triangle above
      }}
    >
      {/* Pointer arrow */}
      <div
        style={{
          position: "absolute",
          top: -10,
          left: "50%",
          transform: "translateX(-50%)",
          width: 0,
          height: 0,
          borderLeft: "9px solid transparent",
          borderRight: "9px solid transparent",
          borderTop: "16px solid #F2F4F7",
          zIndex: 10,
          filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.6))",
        }}
      />

      {/* Spinning SVG */}
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        style={{
          transform: `rotate(${rotation}deg)`,
          transition: "none", // parent controls timing via CSS variable
          display: "block",
          borderRadius: "50%",
          boxShadow: "0 0 0 3px #1E2435, 0 0 32px rgba(0,0,0,0.6)",
        }}
      >
        {prizes.map((pts, i) => {
          const startAngle = i * sliceDeg;
          const endAngle = startAngle + sliceDeg;
          const midAngle = startAngle + sliceDeg / 2;
          const { fill, text } = colorFor(pts);

          // Label position — 70% of radius from centre
          const labelR = r * 0.68;
          const label = polarToCartesian(cx, cy, labelR, midAngle);

          return (
            <g key={i}>
              <path
                d={slicePath(cx, cy, r, startAngle, endAngle)}
                fill={fill}
                stroke="#0B0E14"
                strokeWidth={1.5}
              />
              <text
                x={label.x}
                y={label.y}
                textAnchor="middle"
                dominantBaseline="middle"
                fill={text}
                fontSize={sliceDeg > 20 ? 11 : 9}
                fontWeight="700"
                fontFamily="system-ui, sans-serif"
                style={{ userSelect: "none", pointerEvents: "none" }}
              >
                {pts}
              </text>
            </g>
          );
        })}

        {/* Centre cap */}
        <circle cx={cx} cy={cy} r={18} fill="#0B0E14" stroke="#1E2435" strokeWidth={2} />
        <circle cx={cx} cy={cy} r={6} fill="#2A3148" />
      </svg>
    </div>
  );
}

/**
 * Given the flat SPIN_PRIZES array and a target prize value, returns the
 * rotation (in degrees) needed to land the wheel on one of the matching
 * slices. Adds full spins so the animation is visually satisfying.
 *
 * @param prizes  Flat array of prize values in wheel order.
 * @param prize   The prize to land on.
 * @param currentRotation  The wheel's current rotation (so we don't reset).
 */
export function rotationForPrize(
  prizes: number[],
  prize: number,
  currentRotation: number
): number {
  const total = prizes.length;
  const sliceDeg = 360 / total;

  // Find all matching slice indices
  const matchingIndices: number[] = [];
  prizes.forEach((p, i) => { if (p === prize) matchingIndices.push(i); });

  // Pick one at random
  const idx = matchingIndices[Math.floor(Math.random() * matchingIndices.length)] ?? 0;

  // The slice centre sits at (idx * sliceDeg + sliceDeg/2) degrees from the top
  // We want that angle under the pointer (at the top = 0°).
  // The wheel rotates clockwise; to bring slice[idx] to the top we rotate by:
  //   -(idx * sliceDeg + sliceDeg/2)   (negative = counter-clockwise correction)
  // But we're spinning clockwise, so we add full rotations and correct the offset.
  const sliceCentreDeg = idx * sliceDeg + sliceDeg / 2;
  const spins = 5 * 360; // 5 full rotations
  const target = currentRotation + spins + (360 - (sliceCentreDeg % 360));
  return target;
}
