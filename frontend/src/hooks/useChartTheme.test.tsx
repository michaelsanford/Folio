import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import React from "react";
import { ThemeProvider } from "../context/ThemeContext";
import { useChartTheme } from "./useChartTheme";

describe("useChartTheme Hook", () => {
  it("returns appropriate chart colors for dark mode", () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ThemeProvider defaultTheme="folio-emerald" defaultMode="dark">
        {children}
      </ThemeProvider>
    );

    const { result } = renderHook(() => useChartTheme(), { wrapper });

    expect(result.current.isDark).toBe(true);
    expect(result.current.accentColor).toBe("#3fae86");
    expect(result.current.positiveColor).toBe("#5bbf8a");
    expect(result.current.negativeColor).toBe("#e2725b");
    expect(result.current.palette.length).toBeGreaterThan(0);
    expect(result.current.tooltipBg).toBe("#2d2824");
  });

  it("returns appropriate chart colors for light mode", () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ThemeProvider defaultTheme="folio-emerald" defaultMode="light">
        {children}
      </ThemeProvider>
    );

    const { result } = renderHook(() => useChartTheme(), { wrapper });

    expect(result.current.isDark).toBe(false);
    expect(result.current.accentColor).toBe("#2b7155");
    expect(result.current.tooltipBg).toBe("#fffdf9");
  });

  it("returns bloomberg terminal chart colors", () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ThemeProvider defaultTheme="bloomberg" defaultMode="dark">
        {children}
      </ThemeProvider>
    );

    const { result } = renderHook(() => useChartTheme(), { wrapper });

    expect(result.current.accentColor).toBe("#f59e0b");
    expect(result.current.tooltipBg).toBe("#11131a");
  });

  it.each([
    ["amoled", "dark", "#38bdf8", "#070709"],
    ["amoled", "light", "#036496", "#ffffff"],
    ["rose-pine", "dark", "#ebbcba", "#1f1d2e"],
    ["rose-pine", "light", "#9c3b52", "#fffaf3"],
    ["everforest", "dark", "#aec888", "#272e33"],
    ["everforest", "light", "#456520", "#fffdf2"],
    ["solarized", "dark", "#4bd1c7", "#073642"],
    ["solarized", "light", "#0e6b65", "#fffdf7"],
    ["kanagawa", "dark", "#b49fe3", "#1f1f28"],
    ["kanagawa", "light", "#5a4296", "#fffdf5"],
  ] as const)("returns distinct chart colors for %s (%s)", (theme, mode, accent, tooltipBg) => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ThemeProvider defaultTheme={theme} defaultMode={mode}>
        {children}
      </ThemeProvider>
    );

    const { result } = renderHook(() => useChartTheme(), { wrapper });

    expect(result.current.accentColor).toBe(accent);
    expect(result.current.tooltipBg).toBe(tooltipBg);
    expect(result.current.palette.length).toBeGreaterThanOrEqual(8);
  });
});
