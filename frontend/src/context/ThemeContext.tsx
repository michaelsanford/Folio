import React, { createContext, useContext, useEffect, useState } from "react";
import { isBelowDesktop } from "../hooks/useMediaQuery";

export type ThemeId =
  | "amoled"
  | "bloomberg"
  | "campbell"
  | "catppuccin"
  | "dracula"
  | "everforest"
  | "editorial"
  | "folio-emerald"
  | "gruvbox"
  | "high-contrast"
  | "kanagawa"
  | "nord"
  | "rose-pine"
  | "solarized"
  | "tokyo-night";

export type ColorMode = "light" | "dark" | "system";
export type ResolvedMode = "light" | "dark";

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  accentHex: string;
  darkCanvasHex: string;
  lightCanvasHex: string;
}

export const THEMES: ThemeDefinition[] = [
  {
    id: "amoled",
    name: "AMOLED",
    accentHex: "#38bdf8",
    darkCanvasHex: "#000000",
    lightCanvasHex: "#ffffff",
  },
  {
    id: "bloomberg",
    name: "Bloomberg Terminal",
    accentHex: "#f59e0b",
    darkCanvasHex: "#090a0f",
    lightCanvasHex: "#faf8f5",
  },
  {
    id: "campbell",
    name: "Campbell",
    accentHex: "#f9f1a5",
    darkCanvasHex: "#012456",
    lightCanvasHex: "#f2f2f2",
  },
  {
    id: "catppuccin",
    name: "Catppuccin",
    accentHex: "#94e2d5",
    darkCanvasHex: "#11111b",
    lightCanvasHex: "#eff1f5",
  },
  {
    id: "dracula",
    name: "Dracula",
    accentHex: "#50fa7b",
    darkCanvasHex: "#1e1f29",
    lightCanvasHex: "#f8f8f2",
  },
  {
    id: "everforest",
    name: "Everforest",
    accentHex: "#aec888",
    darkCanvasHex: "#1e2326",
    lightCanvasHex: "#f8f4e3",
  },
  {
    id: "editorial",
    name: "Financial Times",
    accentHex: "#990f3d",
    darkCanvasHex: "#141210",
    lightCanvasHex: "#fff1e5",
  },
  {
    id: "folio-emerald",
    name: "Folio Emerald",
    accentHex: "#3fae86",
    darkCanvasHex: "#1a1715",
    lightCanvasHex: "#faf6ef",
  },
  {
    id: "gruvbox",
    name: "Gruvbox",
    accentHex: "#689d6a",
    darkCanvasHex: "#1d2021",
    lightCanvasHex: "#fbf1c7",
  },
  {
    id: "high-contrast",
    name: "High contrast",
    accentHex: "#ffd60a",
    darkCanvasHex: "#000000",
    lightCanvasHex: "#ffffff",
  },
  {
    id: "kanagawa",
    name: "Kanagawa",
    accentHex: "#b49fe3",
    darkCanvasHex: "#16161d",
    lightCanvasHex: "#f5f0dc",
  },
  {
    id: "nord",
    name: "Nord",
    accentHex: "#88c0d0",
    darkCanvasHex: "#242933",
    lightCanvasHex: "#eceff4",
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    accentHex: "#ebbcba",
    darkCanvasHex: "#191724",
    lightCanvasHex: "#faf4ed",
  },
  {
    id: "solarized",
    name: "Solarized",
    accentHex: "#4bd1c7",
    darkCanvasHex: "#002b36",
    lightCanvasHex: "#fdf6e3",
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    accentHex: "#7dcfff",
    darkCanvasHex: "#16161e",
    lightCanvasHex: "#e1e2e7",
  },
];

/** A device set to ask for more contrast starts on the High contrast theme. */
function prefersMoreContrast(): boolean {
  try {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-contrast: more)").matches;
  } catch {
    return false;
  }
}

export type TypeStyleId = "broadsheet" | "friendly" | "terminal";

export interface TypeStyleDefinition {
  id: TypeStyleId;
  name: string;
  /** Body font stack (mirrors --app-font-sans in index.css). */
  sans: string;
  /** Headline font stack (mirrors --app-font-display). */
  display: string;
  /** Stack for figures; differs from `sans` only in Terminal. */
  figures: string;
}

export const TYPE_STYLES: TypeStyleDefinition[] = [
  {
    id: "friendly",
    name: "Friendly",
    sans: "'Figtree Variable', Figtree, ui-sans-serif, system-ui, sans-serif",
    display: "'Figtree Variable', Figtree, ui-sans-serif, system-ui, sans-serif",
    figures: "Figtree, ui-sans-serif, system-ui, sans-serif",
  },
  {
    id: "broadsheet",
    name: "Broadsheet",
    sans: "'Source Sans 3 Variable', 'Source Sans 3', ui-sans-serif, system-ui, sans-serif",
    display: "'Newsreader Variable', Newsreader, Georgia, 'Times New Roman', serif",
    figures: "'Source Sans 3', ui-sans-serif, system-ui, sans-serif",
  },
  {
    id: "terminal",
    name: "Terminal",
    sans: "'IBM Plex Sans Variable', 'IBM Plex Sans', ui-sans-serif, system-ui, sans-serif",
    display: "'IBM Plex Sans Variable', 'IBM Plex Sans', ui-sans-serif, system-ui, sans-serif",
    figures: "'IBM Plex Mono', ui-monospace, monospace",
  },
];

export interface ThemeContextType {
  theme: ThemeId;
  mode: ColorMode;
  colorMode: ColorMode;
  resolvedMode: ResolvedMode;
  setTheme: (theme: ThemeId) => void;
  setMode: (mode: ColorMode) => void;
  setColorMode: (mode: ColorMode) => void;
  toggleMode: () => void;
  toggleColorMode: () => void;
  activeThemeDef: ThemeDefinition;
  typeStyle: TypeStyleId;
  setTypeStyle: (style: TypeStyleId) => void;
  activeTypeStyleDef: TypeStyleDefinition;
  /** Desktop sidebar collapsed to icons; part of the synced appearance settings. */
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const THEME_STORAGE_KEY = "folio-theme";
const MODE_STORAGE_KEY = "folio-color-mode";
const TYPE_STORAGE_KEY = "folio-type-style";
const SIDEBAR_STORAGE_KEY = "folio-sidebar-collapsed";

/** localStorage can be missing or throw (private windows, blocked storage). */
const readStored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStored = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the setting lasts for this session only */
  }
};

interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: ThemeId;
  defaultMode?: ColorMode;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({
  children,
  defaultTheme,
  defaultMode,
}) => {
  const [theme, setThemeState] = useState<ThemeId>(() => {
    if (defaultTheme) return defaultTheme;
    const stored = readStored(THEME_STORAGE_KEY) as ThemeId;
    if (stored && THEMES.some((t) => t.id === stored)) {
      return stored;
    }
    return prefersMoreContrast() ? "high-contrast" : "folio-emerald";
  });

  const [mode, setModeState] = useState<ColorMode>(() => {
    if (defaultMode) return defaultMode;
    const stored = readStored(MODE_STORAGE_KEY) as ColorMode;
    if (stored && (stored === "light" || stored === "dark" || stored === "system")) {
      return stored;
    }
    return "system";
  });

  const [typeStyle, setTypeStyleState] = useState<TypeStyleId>(() => {
    const stored = readStored(TYPE_STORAGE_KEY) as TypeStyleId;
    if (stored && TYPE_STYLES.some((t) => t.id === stored)) return stored;
    return "broadsheet";
  });

  // A stored choice wins; otherwise tablets start with the narrow rail so the
  // content keeps desktop room, and desktops start expanded.
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(() => {
    const stored = readStored(SIDEBAR_STORAGE_KEY);
    return stored === null ? isBelowDesktop() : stored === "true";
  });

  const [systemIsDark, setSystemIsDark] = useState<boolean>(() => {
    if (typeof window !== "undefined" && window.matchMedia) {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return true;
  });

  // Watch for system color-scheme changes
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (e: MediaQueryListEvent) => setSystemIsDark(e.matches);
    mediaQuery.addEventListener("change", handler);
    return () => mediaQuery.removeEventListener("change", handler);
  }, []);

  const resolvedMode: ResolvedMode = mode === "system" ? (systemIsDark ? "dark" : "light") : mode;

  // Synchronize with DOM attributes
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", theme);
    root.setAttribute("data-mode", resolvedMode);

    if (resolvedMode === "dark") {
      root.classList.add("dark");
      root.classList.remove("light");
    } else {
      root.classList.add("light");
      root.classList.remove("dark");
    }

    // The browser and installed-app title bar take their colour from
    // theme-color; match it to this theme's sidebar.
    const sidebar = getComputedStyle(root).getPropertyValue("--bg-sidebar").trim();
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta && sidebar) meta.content = sidebar;
  }, [theme, resolvedMode]);

  useEffect(() => {
    document.documentElement.setAttribute("data-type", typeStyle);
  }, [typeStyle]);

  const setTypeStyle = (style: TypeStyleId) => {
    setTypeStyleState(style);
    writeStored(TYPE_STORAGE_KEY, style);
  };

  const setTheme = (newTheme: ThemeId) => {
    setThemeState(newTheme);
    writeStored(THEME_STORAGE_KEY, newTheme);
  };

  const setMode = (newMode: ColorMode) => {
    setModeState(newMode);
    writeStored(MODE_STORAGE_KEY, newMode);
  };

  const setSidebarCollapsed = (collapsed: boolean) => {
    setSidebarCollapsedState(collapsed);
    writeStored(SIDEBAR_STORAGE_KEY, String(collapsed));
  };

  const toggleMode = () => {
    const nextMode: ColorMode = resolvedMode === "dark" ? "light" : "dark";
    setMode(nextMode);
  };

  const activeThemeDef = THEMES.find((t) => t.id === theme) || THEMES[0];
  const activeTypeStyleDef = TYPE_STYLES.find((t) => t.id === typeStyle) || TYPE_STYLES[0];

  return (
    <ThemeContext.Provider
      value={{
        theme,
        mode,
        colorMode: mode,
        resolvedMode,
        setTheme,
        setMode,
        setColorMode: setMode,
        toggleMode,
        toggleColorMode: toggleMode,
        activeThemeDef,
        typeStyle,
        setTypeStyle,
        activeTypeStyleDef,
        sidebarCollapsed,
        setSidebarCollapsed,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = (): ThemeContextType => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
};
