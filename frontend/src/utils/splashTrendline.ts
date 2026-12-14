/** Point in normalized viewport coordinates (nx: 0..1 left-to-right, ny: 0..1 top-to-bottom). */
export interface NormalizedPoint {
  nx: number;
  ny: number;
}

/** Point in SVG CSS-pixel coordinates. */
export interface PixelPoint {
  x: number;
  y: number;
}

/** Cubic Bezier segment in SVG CSS-pixel coordinates. */
export interface CubicSegment {
  p1: PixelPoint;
  c1: PixelPoint;
  c2: PixelPoint;
  p2: PixelPoint;
}

/** Precomputed ledger gridline and bottom tick coordinates for a viewport size. */
export interface GridSpec {
  horizontalYs: number[];
  baseY: number;
  tickXs: number[];
}

/** Rendered SVG stroke path, area fill path, and active leading dot coordinates. */
export interface TrendlinePaths {
  lineD: string;
  areaD: string;
  tip: PixelPoint;
}

export const INITIAL_WAKE_POINTS: readonly NormalizedPoint[] = [
  { nx: 0.0, ny: 0.78 },
  { nx: 0.09, ny: 0.68 },
  { nx: 0.19, ny: 0.73 },
];

export const REDUCED_MOTION_WAKING_POINTS: readonly NormalizedPoint[] = [
  { nx: 0.0, ny: 0.78 },
  { nx: 0.22, ny: 0.66 },
  { nx: 0.45, ny: 0.60 },
  { nx: 0.72, ny: 0.45 },
];

export const REDUCED_MOTION_TOPPED_POINTS: readonly NormalizedPoint[] = [
  { nx: 0.0, ny: 0.78 },
  { nx: 0.25, ny: 0.64 },
  { nx: 0.52, ny: 0.55 },
  { nx: 0.78, ny: 0.36 },
  { nx: 1.0, ny: 0.14 },
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Horizontal inset in CSS pixels so edge dots and ticks never clip against the viewport border. */
export function padX(width: number): number {
  return Math.max(18, Math.min(36, width * 0.03));
}

/** Maps a normalized point to SVG pixel coordinates for the given viewport dimensions. */
export function toPixelPoint(pt: NormalizedPoint, width: number, height: number): PixelPoint {
  const inset = padX(width);
  const usableW = Math.max(40, width - inset * 2);
  return {
    x: inset + pt.nx * usableW,
    y: pt.ny * height,
  };
}

/** Computes crisp half-pixel-aligned ledger hairlines and bottom axis ticks. */
export function computeGridSpec(width: number, height: number): GridSpec {
  const horizontalYs: number[] = [];
  for (let i = 1; i <= 6; i++) {
    horizontalYs.push(Math.round(height * (0.14 + (i - 1) * 0.145)) + 0.5);
  }
  const baseY = Math.round(height * 0.885) + 0.5;
  const tickCount = width < 500 ? 7 : 11;
  const inset = padX(width);
  const span = Math.max(0, width - inset * 2);
  const tickXs: number[] = [];
  for (let i = 0; i < tickCount; i++) {
    tickXs.push(Math.round(inset + (span * i) / (tickCount - 1)) + 0.5);
  }
  return { horizontalYs, baseY, tickXs };
}

/** Converts a polyline into smooth Catmull-Rom cubic Bezier segments. */
export function catmullRomSegments(pxPts: readonly PixelPoint[], tension = 0.22): CubicSegment[] {
  const segs: CubicSegment[] = [];
  for (let i = 0; i < pxPts.length - 1; i++) {
    const p0 = pxPts[Math.max(0, i - 1)];
    const p1 = pxPts[i];
    const p2 = pxPts[i + 1];
    const p3 = pxPts[Math.min(pxPts.length - 1, i + 2)];
    segs.push({
      p1,
      c1: {
        x: p1.x + (p2.x - p0.x) * tension,
        y: p1.y + (p2.y - p0.y) * tension,
      },
      c2: {
        x: p2.x - (p3.x - p1.x) * tension,
        y: p2.y - (p3.y - p1.y) * tension,
      },
      p2,
    });
  }
  return segs;
}

/** Splits a cubic Bezier segment at parameter `t` in [0, 1] using De Casteljau's algorithm. */
export function splitBezier(seg: CubicSegment, t: number): CubicSegment {
  const clampedT = clamp(t, 0, 1);
  const lerp = (a: PixelPoint, b: PixelPoint): PixelPoint => ({
    x: a.x + (b.x - a.x) * clampedT,
    y: a.y + (b.y - a.y) * clampedT,
  });
  const q0 = lerp(seg.p1, seg.c1);
  const q1 = lerp(seg.c1, seg.c2);
  const q2 = lerp(seg.c2, seg.p2);
  const r0 = lerp(q0, q1);
  const r1 = lerp(q1, q2);
  const tip = lerp(r0, r1);
  return { p1: seg.p1, c1: q0, c2: r0, p2: tip };
}

/** Cubic ease-out curve for clamped progress `t` in [0, 1]. */
export function easeOutCubic(t: number): number {
  const clampedT = clamp(t, 0, 1);
  return 1 - Math.pow(1 - clampedT, 3);
}

/** Generates the next waking trendline point drifting asymptotically toward the right margin. */
export function nextWakePoint(
  last: NormalizedPoint,
  isPortrait: boolean,
  rng: () => number = Math.random
): NormalizedPoint {
  const nextNx = Math.min(0.86, last.nx + (0.88 - last.nx) * 0.165);
  const minNy = isPortrait ? 0.40 : 0.34;
  const maxNy = isPortrait ? 0.84 : 0.80;

  const step = (rng() - 0.64) * 0.14;
  let nextNy = clamp(last.ny + step, minNy, maxNy);
  if (Math.abs(nextNy - last.ny) < 0.025) {
    nextNy = clamp(last.ny - 0.04, minNy, maxNy);
  }
  return { nx: nextNx, ny: nextNy };
}

/** Produces the two final surge coordinates driving the curve to the upper-right peak. */
export function topOutPoints(last: NormalizedPoint): [NormalizedPoint, NormalizedPoint] {
  const midNx = Math.min(0.95, last.nx + (1 - last.nx) * 0.48);
  const midNy = Math.max(0.22, last.ny - (last.ny - 0.14) * 0.42);
  return [
    { nx: midNx, ny: midNy },
    { nx: 1.0, ny: 0.13 },
  ];
}

/** Builds SVG path strings and tip coordinate for the partially drawn trendline. */
export function buildTrendlinePaths(
  points: readonly NormalizedPoint[],
  committedCount: number,
  segmentProgress: number,
  width: number,
  height: number
): TrendlinePaths | null {
  if (points.length < 2) return null;

  const pxPts = points.map((pt) => toPixelPoint(pt, width, height));
  const segs = catmullRomSegments(pxPts);
  const activeSegIdx = Math.min(segs.length - 1, Math.max(0, committedCount - 1));
  const progress = clamp(segmentProgress, 0, 1);

  const drawnSegs: CubicSegment[] = [];
  for (let i = 0; i < segs.length; i++) {
    if (i < activeSegIdx) {
      drawnSegs.push(segs[i]);
    } else if (i === activeSegIdx) {
      drawnSegs.push(committedCount < points.length ? splitBezier(segs[i], progress) : segs[i]);
      break;
    }
  }

  if (drawnSegs.length === 0) return null;

  const startPt = drawnSegs[0].p1;
  const endPt = drawnSegs[drawnSegs.length - 1].p2;
  const lineD =
    `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} ` +
    drawnSegs
      .map(
        (s) =>
          `C ${s.c1.x.toFixed(1)} ${s.c1.y.toFixed(1)}, ${s.c2.x.toFixed(1)} ${s.c2.y.toFixed(1)}, ${s.p2.x.toFixed(1)} ${s.p2.y.toFixed(1)}`
      )
      .join(" ");

  const bottomY = (height * 0.92).toFixed(1);
  const areaD = `${lineD} L ${endPt.x.toFixed(1)} ${bottomY} L ${startPt.x.toFixed(1)} ${bottomY} Z`;
  return { lineD, areaD, tip: endPt };
}

/** Parses optional `?preview-splash` duration in ms (defaults to 4000, clamped to 500..30000). */
export function parsePreviewSplashMs(search: string): number | null {
  const raw = new URLSearchParams(search).get("preview-splash");
  if (raw === null) return null;
  if (raw.trim() === "") return 4000;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return 4000;
  return clamp(parsed, 500, 30_000);
}
