import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FolioMark } from "./FolioMark";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { loneText, secondaryButton } from "./ui";
import {
  INITIAL_WAKE_POINTS,
  REDUCED_MOTION_TOPPED_POINTS,
  REDUCED_MOTION_WAKING_POINTS,
  buildTrendlinePaths,
  computeGridSpec,
  easeOutCubic,
  nextWakePoint,
  topOutPoints,
  type NormalizedPoint,
} from "../../utils/splashTrendline";

/** Past this, the server is starting up after a quiet spell; say so. */
export const WAKING_DELAY_MS = 1500;
export const WAKING_MESSAGE = "Folio is waking up…";

/** Delay before showing the splash overlay for returning signed-in sessions. */
export const RETURNING_SPLASH_DELAY_MS = 400;
/** Below this elapsed visible time, skip the surge and cross-fade directly. */
export const FAST_LOAD_BYPASS_MS = 350;
/** Brief peak bloom hold before cross-fading to the loaded app. */
export const TOP_OUT_HOLD_MS = 140;
/** Cross-fade duration into the loaded app. */
export const FADE_OUT_MS = 420;

type SplashPhase = "waking" | "topping-out" | "fading" | "done";

export interface StartupSplashProps {
  /** Initial session check and bootstrap data have finished loading. */
  ready?: boolean;
  /** The server could not be reached; offer to try again. */
  unreachable?: boolean;
  onRetry?: () => void;
  /** Wait this many milliseconds before revealing (0 for fresh loads). */
  delayShowMs?: number;
  /** Called once the exit fade finishes (or immediately if ready before `delayShowMs`). */
  onExited?: () => void;
}

function readReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function readViewportSize(): { width: number; height: number } {
  if (typeof window === "undefined") return { width: 1024, height: 768 };
  return {
    width: window.innerWidth || 1024,
    height: window.innerHeight || 768,
  };
}

/**
 * Full-viewport market trendline splash shown while initial startup or cold-start
 * wake-up is pending, topping out and cross-fading once the app is ready.
 */
export const StartupSplash: React.FC<StartupSplashProps> = ({
  ready = false,
  unreachable = false,
  onRetry,
  delayShowMs = 0,
  onExited,
}) => {
  const rawUid = useId();
  const uid = useMemo(() => `splash-${rawUid.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawUid]);
  const areaGradId = `${uid}-area`;
  const lineGlowId = `${uid}-line-glow`;
  const dotGlowId = `${uid}-dot-glow`;

  const [visible, setVisible] = useState<boolean>(() => delayShowMs <= 0 || unreachable);
  const [entered, setEntered] = useState<boolean>(() => delayShowMs <= 0 || unreachable);
  const [phase, setPhase] = useState<SplashPhase>("waking");
  const [reducedMotion, setReducedMotion] = useState<boolean>(readReducedMotion);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(readViewportSize);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const linePathRef = useRef<SVGPathElement | null>(null);
  const areaPathRef = useRef<SVGPathElement | null>(null);
  const pulseRingRef = useRef<SVGCircleElement | null>(null);
  const dotHaloRef = useRef<SVGCircleElement | null>(null);
  const dotCoreRef = useRef<SVGCircleElement | null>(null);
  const dotCenterRef = useRef<SVGCircleElement | null>(null);

  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const phaseRef = useRef<SplashPhase>("waking");
  const exitedRef = useRef(false);
  const shownAtRef = useRef<number>(typeof performance !== "undefined" ? performance.now() : 0);

  const pointsRef = useRef<NormalizedPoint[]>([...INITIAL_WAKE_POINTS]);
  const committedCountRef = useRef<number>(2);
  const segmentProgressRef = useRef<number>(1);
  const segmentStartMsRef = useRef<number>(0);
  const segmentDurationMsRef = useRef<number>(440);

  const nextPointTimerRef = useRef<number | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const clearAnimationTimers = useCallback(() => {
    if (nextPointTimerRef.current !== null) {
      window.clearTimeout(nextPointTimerRef.current);
      nextPointTimerRef.current = null;
    }
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const notifyExited = useCallback(() => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    onExitedRef.current?.();
  }, []);

  const beginFadeOut = useCallback(() => {
    if (phaseRef.current === "fading" || phaseRef.current === "done") return;
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    phaseRef.current = "fading";
    setPhase("fading");

    const fadeMs = reducedMotionRef.current ? 120 : FADE_OUT_MS;
    if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = window.setTimeout(() => {
      fadeTimerRef.current = null;
      phaseRef.current = "done";
      setPhase("done");
      notifyExited();
    }, fadeMs);
  }, [notifyExited]);

  const finishTopOut = useCallback(() => {
    if (phaseRef.current !== "topping-out" || holdTimerRef.current !== null) return;
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    dotHaloRef.current?.setAttribute("r", "18");
    dotHaloRef.current?.setAttribute("opacity", "0.38");

    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      beginFadeOut();
    }, reducedMotionRef.current ? 60 : TOP_OUT_HOLD_MS);
  }, [beginFadeOut]);

  const drawCurve = useCallback(
    (now: number) => {
      const pts = pointsRef.current;
      if (pts.length < 2) return;

      if (committedCountRef.current < pts.length) {
        const rawT = Math.min(1, Math.max(0, (now - segmentStartMsRef.current) / segmentDurationMsRef.current));
        segmentProgressRef.current = easeOutCubic(rawT);
        if (rawT >= 1) {
          committedCountRef.current += 1;
          if (committedCountRef.current < pts.length) {
            segmentStartMsRef.current = now;
            segmentProgressRef.current = 0;
          }
        }
      } else {
        segmentProgressRef.current = 1;
      }

      const { width, height } = viewportRef.current;
      const paths = buildTrendlinePaths(
        pts,
        committedCountRef.current,
        segmentProgressRef.current,
        width,
        height
      );
      if (!paths) return;

      linePathRef.current?.setAttribute("d", paths.lineD);
      areaPathRef.current?.setAttribute("d", paths.areaD);
      const cx = paths.tip.x.toFixed(1);
      const cy = paths.tip.y.toFixed(1);
      for (const el of [pulseRingRef.current, dotHaloRef.current, dotCoreRef.current, dotCenterRef.current]) {
        el?.setAttribute("cx", cx);
        el?.setAttribute("cy", cy);
      }

      if (phaseRef.current === "topping-out" && committedCountRef.current >= pts.length) {
        finishTopOut();
      }
    },
    [finishTopOut]
  );

  // Track prefers-reduced-motion dynamically
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Delayed reveal for returning sessions (skips splash entirely when warm load finishes in time)
  useEffect(() => {
    if (visible) return;
    if (unreachable) {
      shownAtRef.current = performance.now();
      setVisible(true);
      setEntered(true);
      return;
    }
    if (ready) {
      notifyExited();
      return;
    }
    const timer = window.setTimeout(() => {
      shownAtRef.current = performance.now();
      setVisible(true);
    }, delayShowMs);
    return () => window.clearTimeout(timer);
  }, [visible, unreachable, ready, delayShowMs, notifyExited]);

  // Smooth fade-in once a delayed splash becomes visible
  useEffect(() => {
    if (!visible || entered) return;
    const raf = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(raf);
  }, [visible, entered]);

  // Keep SVG viewBox in CSS pixels so strokes and leading dot stay distortion-free across desktop & mobile
  useEffect(() => {
    if (!visible) return;
    const el = overlayRef.current;
    if (!el) return;

    const updateSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setViewport((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };

    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      updateSize(rect.width, rect.height);
    }

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          updateSize(entry.contentRect.width, entry.contentRect.height);
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    }

    const onResize = () => updateSize(window.innerWidth, window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [visible]);

  // Re-project existing points whenever viewport dimensions change
  useEffect(() => {
    if (!visible) return;
    drawCurve(performance.now());
  }, [visible, viewport, drawCurve]);

  // Main waking / unreachable curve lifecycle
  useEffect(() => {
    clearAnimationTimers();
    if (!visible) return;

    if (unreachable) {
      phaseRef.current = "waking";
      setPhase("waking");
      if (pointsRef.current.length < 2) {
        pointsRef.current = [...INITIAL_WAKE_POINTS];
        committedCountRef.current = pointsRef.current.length;
      }
      drawCurve(performance.now());
      return;
    }

    exitedRef.current = false;
    shownAtRef.current = performance.now();
    phaseRef.current = "waking";
    setPhase("waking");
    dotHaloRef.current?.setAttribute("r", "10");
    dotHaloRef.current?.setAttribute("opacity", "0.22");

    if (reducedMotion) {
      pointsRef.current = [...REDUCED_MOTION_WAKING_POINTS];
      committedCountRef.current = pointsRef.current.length;
      segmentProgressRef.current = 1;
      drawCurve(performance.now());
      return clearAnimationTimers;
    }

    pointsRef.current = [...INITIAL_WAKE_POINTS];
    committedCountRef.current = 2;
    segmentProgressRef.current = 0;
    segmentStartMsRef.current = performance.now();
    segmentDurationMsRef.current = 440;

    let cancelled = false;

    const scheduleNextPoint = () => {
      if (cancelled || phaseRef.current !== "waking") return;
      const delay = 480 + Math.random() * 220;
      nextPointTimerRef.current = window.setTimeout(() => {
        if (cancelled || phaseRef.current !== "waking") return;
        const pts = pointsRef.current;
        const last = pts[pts.length - 1] ?? INITIAL_WAKE_POINTS[INITIAL_WAKE_POINTS.length - 1];
        const { width, height } = viewportRef.current;
        const nextPt = nextWakePoint(last, height > width);
        pointsRef.current = [...pts, nextPt];
        if (committedCountRef.current === pointsRef.current.length - 1) {
          segmentStartMsRef.current = performance.now();
          segmentDurationMsRef.current = 420;
        }
        scheduleNextPoint();
      }, delay);
    };

    const tick = () => {
      if (cancelled) return;
      drawCurve(performance.now());
      const finishedTopOut =
        phaseRef.current === "topping-out" && committedCountRef.current >= pointsRef.current.length;
      if (!finishedTopOut && (phaseRef.current === "waking" || phaseRef.current === "topping-out")) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };

    drawCurve(performance.now());
    rafIdRef.current = window.requestAnimationFrame(tick);
    scheduleNextPoint();

    return () => {
      cancelled = true;
      clearAnimationTimers();
    };
  }, [visible, unreachable, reducedMotion, clearAnimationTimers, drawCurve]);

  // Trigger fast-load bypass or top-out surge once app data is ready
  useEffect(() => {
    if (!visible || unreachable || !ready || phaseRef.current !== "waking") return;

    if (nextPointTimerRef.current !== null) {
      window.clearTimeout(nextPointTimerRef.current);
      nextPointTimerRef.current = null;
    }

    const elapsed = performance.now() - shownAtRef.current;
    if (elapsed < FAST_LOAD_BYPASS_MS) {
      beginFadeOut();
      return;
    }

    phaseRef.current = "topping-out";
    setPhase("topping-out");

    if (reducedMotion) {
      pointsRef.current = [...REDUCED_MOTION_TOPPED_POINTS];
      committedCountRef.current = pointsRef.current.length;
      segmentProgressRef.current = 1;
      drawCurve(performance.now());
      return;
    }

    const pts = pointsRef.current;
    const last = pts[pts.length - 1] ?? INITIAL_WAKE_POINTS[INITIAL_WAKE_POINTS.length - 1];
    const [mid, peak] = topOutPoints(last);
    pointsRef.current = [...pts, mid, peak];
    committedCountRef.current = pointsRef.current.length - 2;
    segmentProgressRef.current = 0;
    segmentStartMsRef.current = performance.now();
    segmentDurationMsRef.current = 240;
  }, [ready, visible, unreachable, reducedMotion, beginFadeOut, drawCurve]);

  const waking = useDelayedFlag(visible && !unreachable && phase === "waking", WAKING_DELAY_MS);
  const grid = useMemo(() => computeGridSpec(viewport.width, viewport.height), [viewport.width, viewport.height]);

  if (!visible) return null;

  const isToppedOut = phase !== "waking";
  const isFading = phase === "fading" || phase === "done";
  const isShown = entered && !isFading;

  return (
    <div
      ref={overlayRef}
      data-testid="startup-splash"
      data-phase={phase}
      data-topped-out={isToppedOut ? "true" : "false"}
      data-unreachable={unreachable ? "true" : "false"}
      className={`splash-overlay fixed inset-0 z-[200] bg-canvas overflow-hidden select-none ${
        isShown ? "opacity-100" : "opacity-0 pointer-events-none"
      }`}
    >
      <svg
        viewBox={`0 0 ${viewport.width} ${viewport.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className="absolute inset-0 w-full h-full block"
      >
        <defs>
          <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.24" />
            <stop offset="70%" stopColor="var(--accent-primary)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0" />
          </linearGradient>
          <filter id={lineGlowId} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="4.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id={dotGlowId} x="-150%" y="-150%" width="400%" height="400%">
            <feGaussianBlur stdDeviation="7" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <g>
          {grid.horizontalYs.map((y, idx) => (
            <line
              key={`h-${idx}`}
              x1="0"
              y1={y}
              x2={viewport.width}
              y2={y}
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
          ))}
          {grid.tickXs.map((x, idx) => (
            <line
              key={`t-${idx}`}
              x1={x}
              y1={grid.baseY}
              x2={x}
              y2={grid.baseY + 7}
              stroke="var(--border-subtle)"
              strokeWidth="1.2"
            />
          ))}
        </g>

        <path ref={areaPathRef} fill={`url(#${areaGradId})`} opacity={unreachable ? 0.25 : 1} />
        <path
          ref={linePathRef}
          fill="none"
          stroke="var(--accent-primary)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          filter={`url(#${lineGlowId})`}
          opacity={unreachable ? 0.35 : 1}
        />
        <g filter={`url(#${dotGlowId})`} opacity={unreachable ? 0.35 : 1}>
          <circle
            ref={pulseRingRef}
            className="splash-pulse-ring"
            cx="0"
            cy="0"
            r="8"
            fill="var(--accent-primary)"
            opacity="0.35"
          />
          <circle ref={dotHaloRef} cx="0" cy="0" r="10" fill="var(--accent-primary)" opacity="0.22" />
          <circle ref={dotCoreRef} cx="0" cy="0" r="4.5" fill="var(--accent-primary)" />
          <circle ref={dotCenterRef} cx="0" cy="0" r="1.8" fill="#ffffff" opacity="0.85" />
        </g>
      </svg>

      <div className="relative z-[2] w-full h-full flex flex-col items-center justify-center p-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] pointer-events-none">
        <div className="splash-scrim flex flex-col items-center justify-center text-center px-10 py-7 rounded-full pointer-events-auto">
          {unreachable ? (
            <>
              <FolioMark className="w-13 h-13 md:w-14 md:h-14" />
              <p role="alert" className="mt-4 text-lg md:text-xl text-main">
                Folio isn&rsquo;t responding.
              </p>
              <button type="button" onClick={onRetry} className={`mt-4 ${secondaryButton}`}>
                Try again
              </button>
            </>
          ) : (
            <>
              <FolioMark className="w-13 h-13 md:w-14 md:h-14" label="Folio" />
              <p
                role="status"
                className={`splash-status mt-4 text-center break-words text-lg md:text-xl text-sub min-h-[1.75rem] ${
                  waking ? "opacity-100 translate-y-0" : "opacity-0 translate-y-1"
                }`}
              >
                {waking ? WAKING_MESSAGE : ""}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

/** In the app shell while its data is still on the way: "Loading…", then the waking cue. */
export const ShellLoading: React.FC = () => {
  const waking = useDelayedFlag(true, WAKING_DELAY_MS);
  return (
    <div role="status" className={`min-h-[60vh] py-16 px-4 flex items-center justify-center gap-4 text-center ${loneText}`}>
      <span
        className="animate-spin rounded-full h-6 w-6 shrink-0 border-2 border-[var(--border-default)] border-t-[var(--accent-primary)]"
        aria-hidden="true"
      />
      {waking ? WAKING_MESSAGE : "Loading…"}
    </div>
  );
};
