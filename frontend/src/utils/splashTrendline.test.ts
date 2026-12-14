import { describe, it, expect } from "vitest";
import {
  INITIAL_WAKE_POINTS,
  buildTrendlinePaths,
  catmullRomSegments,
  computeGridSpec,
  easeOutCubic,
  nextWakePoint,
  padX,
  parsePreviewSplashMs,
  splitBezier,
  toPixelPoint,
  topOutPoints,
} from "./splashTrendline";

describe("splashTrendline", () => {
  it("computes clamped horizontal padding and pixel coordinates across mobile and desktop", () => {
    expect(padX(390)).toBe(18);
    expect(padX(1200)).toBe(36);
    expect(padX(1920)).toBe(36);

    const mobileLeft = toPixelPoint({ nx: 0, ny: 0.5 }, 390, 844);
    const mobileRight = toPixelPoint({ nx: 1, ny: 0.5 }, 390, 844);
    expect(mobileLeft).toEqual({ x: 18, y: 422 });
    expect(mobileRight).toEqual({ x: 372, y: 422 });

    const desktopLeft = toPixelPoint({ nx: 0, ny: 0.25 }, 1440, 900);
    const desktopRight = toPixelPoint({ nx: 1, ny: 0.25 }, 1440, 900);
    expect(desktopLeft).toEqual({ x: 36, y: 225 });
    expect(desktopRight).toEqual({ x: 1404, y: 225 });
  });

  it("computes 6 horizontal lines and responsive bottom tick counts", () => {
    const mobileGrid = computeGridSpec(390, 844);
    expect(mobileGrid.horizontalYs).toHaveLength(6);
    expect(mobileGrid.tickXs).toHaveLength(7);

    const desktopGrid = computeGridSpec(1440, 900);
    expect(desktopGrid.horizontalYs).toHaveLength(6);
    expect(desktopGrid.tickXs).toHaveLength(11);
    expect(desktopGrid.baseY).toBe(Math.round(900 * 0.885) + 0.5);
  });

  it("builds Catmull-Rom segments and splits Bezier curves via De Casteljau", () => {
    const segs = catmullRomSegments([
      { x: 0, y: 100 },
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ]);
    expect(segs).toHaveLength(2);

    const linearSeg = {
      p1: { x: 0, y: 100 },
      c1: { x: 25, y: 100 },
      c2: { x: 75, y: 100 },
      p2: { x: 100, y: 100 },
    };
    const half = splitBezier(linearSeg, 0.5);
    expect(half.p1).toEqual({ x: 0, y: 100 });
    expect(half.p2.x).toBeCloseTo(50, 5);
    expect(half.p2.y).toBeCloseTo(100, 5);

    expect(splitBezier(segs[0], 0).p2).toEqual(segs[0].p1);
    expect(splitBezier(segs[0], 1).p2).toEqual(segs[0].p2);
  });

  it("eases progress monotonically in [0, 1]", () => {
    expect(easeOutCubic(-0.5)).toBe(0);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 5);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(1.5)).toBe(1);
  });

  it("advances waking points asymptotically within corridor and avoids flatlines", () => {
    const nearFlat = nextWakePoint({ nx: 0.2, ny: 0.7 }, false, () => 0.64);
    expect(nearFlat.nx).toBeGreaterThan(0.2);
    expect(nearFlat.nx).toBeLessThanOrEqual(0.86);
    expect(Math.abs(nearFlat.ny - 0.7)).toBeGreaterThanOrEqual(0.025);

    const portrait = nextWakePoint({ nx: 0.85, ny: 0.35 }, true, () => 0);
    expect(portrait.nx).toBeCloseTo(0.85495, 5);
    expect(portrait.ny).toBeGreaterThanOrEqual(0.40);
    expect(portrait.ny).toBeLessThanOrEqual(0.84);

    const capped = nextWakePoint({ nx: 0.86, ny: 0.5 }, false, () => 0.5);
    expect(capped.nx).toBe(0.86);
  });

  it("generates two top-out points ending at the upper-right peak", () => {
    const [mid, peak] = topOutPoints({ nx: 0.7, ny: 0.48 });
    expect(mid.nx).toBeGreaterThan(0.7);
    expect(mid.nx).toBeLessThanOrEqual(0.95);
    expect(mid.ny).toBeLessThan(0.48);
    expect(peak).toEqual({ nx: 1.0, ny: 0.13 });
  });

  it("builds SVG stroke and closed area paths", () => {
    expect(buildTrendlinePaths([{ nx: 0, ny: 0.5 }], 1, 1, 1000, 600)).toBeNull();

    const paths = buildTrendlinePaths(INITIAL_WAKE_POINTS, 2, 0.5, 1000, 600);
    expect(paths).not.toBeNull();
    expect(paths?.lineD).toMatch(/^M \d+\.\d \d+\.\d C /);
    expect(paths?.areaD).toContain("552.0 Z");
  });

  it("parses ?preview-splash values and clamps bounds", () => {
    expect(parsePreviewSplashMs("")).toBeNull();
    expect(parsePreviewSplashMs("?view=ledger")).toBeNull();
    expect(parsePreviewSplashMs("?preview-splash")).toBe(4000);
    expect(parsePreviewSplashMs("?preview-splash=abc")).toBe(4000);
    expect(parsePreviewSplashMs("?preview-splash=250")).toBe(500);
    expect(parsePreviewSplashMs("?preview-splash=6500")).toBe(6500);
    expect(parsePreviewSplashMs("?preview-splash=90000")).toBe(30000);
  });
});
