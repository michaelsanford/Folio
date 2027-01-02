import { useTheme, type ThemeId } from "../context/ThemeContext";
import { useIsPhone } from "./useMediaQuery";

export interface ChartThemeTokens {
  isDark: boolean;
  textColor: string;
  subtleTextColor: string;
  gridLineColor: string;
  axisLineColor: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  accentColor: string;
  accentGradient: {
    start: string;
    end: string;
  };
  positiveColor: string;
  negativeColor: string;
  neutralColor: string;
  palette: string[];
  /** Label and tooltip font for the active type style. */
  fontFamily: string;
  /** Font for numbers on axes and in tooltips. */
  figureFontFamily: string;
  /** Axis labels and legends: as large as the app's smallest text. */
  axisFontSize: number;
  /** Tooltips and in-chart labels: one step up. */
  labelFontSize: number;
}

type ColorTokens = Omit<ChartThemeTokens, "fontFamily" | "figureFontFamily" | "axisFontSize" | "labelFontSize">;

export const useChartTheme = (): ChartThemeTokens => {
  const { theme, resolvedMode, activeTypeStyleDef } = useTheme();
  const isPhone = useIsPhone();
  return {
    ...colorTokens(theme, resolvedMode === "dark"),
    fontFamily: activeTypeStyleDef.sans,
    figureFontFamily: activeTypeStyleDef.figures,
    axisFontSize: isPhone ? 15 : 13,
    labelFontSize: isPhone ? 16 : 14,
  };
};

const colorTokens = (theme: ThemeId, isDark: boolean): ColorTokens => {
  switch (theme) {
    case "amoled":
      return {
        isDark,
        textColor: isDark ? "#f5f7fa" : "#090b10",
        subtleTextColor: isDark ? "#acb3c0" : "#464c59",
        gridLineColor: isDark ? "rgba(245, 247, 250, 0.1)" : "rgba(9, 11, 16, 0.08)",
        axisLineColor: isDark ? "rgba(245, 247, 250, 0.18)" : "rgba(9, 11, 16, 0.16)",
        tooltipBg: isDark ? "#070709" : "#ffffff",
        tooltipBorder: isDark ? "rgba(245, 247, 250, 0.22)" : "rgba(9, 11, 16, 0.16)",
        tooltipText: isDark ? "#f5f7fa" : "#090b10",
        accentColor: isDark ? "#38bdf8" : "#036496",
        accentGradient: {
          start: isDark ? "rgba(56, 189, 248, 0.35)" : "rgba(3, 100, 150, 0.2)",
          end: isDark ? "rgba(56, 189, 248, 0.0)" : "rgba(3, 100, 150, 0.0)",
        },
        positiveColor: isDark ? "#34d399" : "#046e48",
        negativeColor: isDark ? "#fb7185" : "#be123c",
        neutralColor: isDark ? "#94a3b8" : "#556477",
        palette: isDark
          ? ["#38bdf8", "#34d399", "#a78bfa", "#fbbf24", "#fb7185", "#2dd4bf", "#60a5fa", "#94a3b8"]
          : ["#036496", "#046e48", "#744cb2", "#8f5200", "#be123c", "#0c7269", "#2b5ec2", "#556477"],
      };

    case "rose-pine":
      return {
        isDark,
        textColor: isDark ? "#e0def4" : "#2e2a45",
        subtleTextColor: isDark ? "#bcb6d6" : "#4b4566",
        gridLineColor: isDark ? "rgba(224, 222, 244, 0.08)" : "rgba(46, 42, 69, 0.09)",
        axisLineColor: isDark ? "rgba(224, 222, 244, 0.18)" : "rgba(46, 42, 69, 0.16)",
        tooltipBg: isDark ? "#1f1d2e" : "#fffaf3",
        tooltipBorder: isDark ? "#403d52" : "#dfdad9",
        tooltipText: isDark ? "#e0def4" : "#2e2a45",
        accentColor: isDark ? "#ebbcba" : "#9c3b52",
        accentGradient: {
          start: isDark ? "rgba(235, 188, 186, 0.35)" : "rgba(156, 59, 82, 0.2)",
          end: isDark ? "rgba(235, 188, 186, 0.0)" : "rgba(156, 59, 82, 0.0)",
        },
        positiveColor: isDark ? "#9ccfd8" : "#24667d",
        negativeColor: isDark ? "#f28aa8" : "#a8244b",
        neutralColor: isDark ? "#bcb6d6" : "#4b4566",
        palette: isDark
          ? ["#ebbcba", "#9ccfd8", "#c4a7e7", "#f6c177", "#f28aa8", "#45bdb0", "#84a9ff", "#9eaec4"]
          : ["#9c3b52", "#24667d", "#744cad", "#8b5309", "#a8244b", "#006d64", "#2b5cbb", "#546275"],
      };

    case "everforest":
      return {
        isDark,
        textColor: isDark ? "#e2d9c2" : "#262e33",
        subtleTextColor: isDark ? "#cfc7b4" : "#424b50",
        gridLineColor: isDark ? "rgba(226, 217, 194, 0.08)" : "rgba(38, 46, 51, 0.09)",
        axisLineColor: isDark ? "rgba(226, 217, 194, 0.18)" : "rgba(38, 46, 51, 0.16)",
        tooltipBg: isDark ? "#272e33" : "#fffdf2",
        tooltipBorder: isDark ? "#495156" : "#d3c6aa",
        tooltipText: isDark ? "#e2d9c2" : "#262e33",
        accentColor: isDark ? "#aec888" : "#456520",
        accentGradient: {
          start: isDark ? "rgba(174, 200, 136, 0.32)" : "rgba(69, 101, 32, 0.2)",
          end: isDark ? "rgba(174, 200, 136, 0.0)" : "rgba(69, 101, 32, 0.0)",
        },
        positiveColor: isDark ? "#87c997" : "#256b47",
        negativeColor: isDark ? "#f79ea1" : "#a8292d",
        neutralColor: isDark ? "#cfc7b4" : "#424b50",
        palette: isDark
          ? ["#aec888", "#87c997", "#66bbf5", "#e0c285", "#f79ea1", "#c4a3fc", "#4bc4b6", "#a5b5ca"]
          : ["#456520", "#256b47", "#046292", "#855200", "#a8292d", "#6f47a8", "#006960", "#4f5d70"],
      };

    case "solarized":
      return {
        isDark,
        textColor: isDark ? "#f5f0df" : "#073642",
        subtleTextColor: isDark ? "#c6d2d0" : "#394d53",
        gridLineColor: isDark ? "rgba(147, 161, 161, 0.16)" : "rgba(7, 54, 66, 0.1)",
        axisLineColor: isDark ? "rgba(147, 161, 161, 0.3)" : "rgba(7, 54, 66, 0.2)",
        tooltipBg: isDark ? "#073642" : "#fffdf7",
        tooltipBorder: isDark ? "#2b5965" : "#cfc6ae",
        tooltipText: isDark ? "#f5f0df" : "#073642",
        accentColor: isDark ? "#4bd1c7" : "#0e6b65",
        accentGradient: {
          start: isDark ? "rgba(75, 209, 199, 0.34)" : "rgba(14, 107, 101, 0.22)",
          end: isDark ? "rgba(75, 209, 199, 0.0)" : "rgba(14, 107, 101, 0.0)",
        },
        positiveColor: isDark ? "#a4c42b" : "#546300",
        negativeColor: isDark ? "#ff9692" : "#b3201e",
        neutralColor: isDark ? "#c6d2d0" : "#394d53",
        palette: isDark
          ? ["#4bd1c7", "#a4c42b", "#6bc3fc", "#ebba34", "#ff9692", "#caacfe", "#94bcff", "#acbcd2"]
          : ["#0e6b65", "#546300", "#045f8e", "#7d5800", "#b3201e", "#6c44a3", "#2554b0", "#4c5a6d"],
      };

    case "kanagawa":
      return {
        isDark,
        textColor: isDark ? "#e2ddc4" : "#2b2a38",
        subtleTextColor: isDark ? "#c2bead" : "#464456",
        gridLineColor: isDark ? "rgba(226, 221, 196, 0.08)" : "rgba(43, 42, 56, 0.09)",
        axisLineColor: isDark ? "rgba(226, 221, 196, 0.18)" : "rgba(43, 42, 56, 0.16)",
        tooltipBg: isDark ? "#1f1f28" : "#fffdf5",
        tooltipBorder: isDark ? "#3c3c4f" : "#d2c9ae",
        tooltipText: isDark ? "#e2ddc4" : "#2b2a38",
        accentColor: isDark ? "#b49fe3" : "#5a4296",
        accentGradient: {
          start: isDark ? "rgba(180, 159, 227, 0.34)" : "rgba(90, 66, 150, 0.2)",
          end: isDark ? "rgba(180, 159, 227, 0.0)" : "rgba(90, 66, 150, 0.0)",
        },
        positiveColor: isDark ? "#96c78c" : "#316333",
        negativeColor: isDark ? "#f28e97" : "#a62435",
        neutralColor: isDark ? "#c2bead" : "#464456",
        palette: isDark
          ? ["#b49fe3", "#96c78c", "#62b7f2", "#e6c384", "#f28e97", "#47c0b2", "#88afff", "#a1b1c7"]
          : ["#5a4296", "#316333", "#045e8d", "#825100", "#a62435", "#00655c", "#2453af", "#4b596c"],
      };

    case "bloomberg":
      return {
        isDark,
        textColor: isDark ? "#cbd5e1" : "#44403c",
        subtleTextColor: isDark ? "#9ca8b9" : "#534e4a",
        gridLineColor: isDark ? "rgba(71, 85, 105, 0.25)" : "rgba(216, 205, 178, 0.6)",
        axisLineColor: isDark ? "#334155" : "#d8cdb2",
        tooltipBg: isDark ? "#11131a" : "#ffffff",
        tooltipBorder: isDark ? "#f59e0b" : "#d8cdb2",
        tooltipText: isDark ? "#f8fafc" : "#1c1917",
        accentColor: isDark ? "#f59e0b" : "#b45309",
        accentGradient: {
          start: isDark ? "rgba(245, 158, 11, 0.45)" : "rgba(180, 83, 9, 0.35)",
          end: isDark ? "rgba(245, 158, 11, 0.0)" : "rgba(180, 83, 9, 0.0)",
        },
        positiveColor: isDark ? "#10b981" : "#059669",
        negativeColor: isDark ? "#f43f5e" : "#e11d48",
        neutralColor: isDark ? "#64748b" : "#78716c",
        palette: isDark
          ? ["#f59e0b", "#10b981", "#38bdf8", "#fbbf24", "#f43f5e", "#a855f7", "#34d399", "#94a3b8"]
          : ["#b45309", "#059669", "#0284c7", "#d97706", "#e11d48", "#7e22ce", "#0d9488", "#64748b"],
      };

    case "editorial":
      return {
        isDark,
        textColor: isDark ? "#e7e5e4" : "#111827",
        subtleTextColor: isDark ? "#b3aeab" : "#464b55",
        gridLineColor: isDark ? "rgba(120, 113, 108, 0.25)" : "rgba(220, 194, 174, 0.6)",
        axisLineColor: isDark ? "#44403c" : "#dcc2ae",
        tooltipBg: isDark ? "#1c1917" : "#ffffff",
        tooltipBorder: isDark ? "#990f3d" : "#dcc2ae",
        tooltipText: isDark ? "#f5f5f4" : "#111827",
        accentColor: isDark ? "#fb7185" : "#990f3d",
        accentGradient: {
          start: isDark ? "rgba(251, 113, 133, 0.45)" : "rgba(153, 15, 61, 0.35)",
          end: isDark ? "rgba(251, 113, 133, 0.0)" : "rgba(153, 15, 61, 0.0)",
        },
        positiveColor: isDark ? "#34d399" : "#006644",
        negativeColor: isDark ? "#f43f5e" : "#cc0000",
        neutralColor: isDark ? "#a8a29e" : "#6b7280",
        palette: isDark
          ? ["#fb7185", "#34d399", "#38bdf8", "#fbbf24", "#c084fc", "#f43f5e", "#2dd4bf", "#a8a29e"]
          : ["#990f3d", "#006644", "#0f5499", "#b35b00", "#593380", "#cc0000", "#008075", "#6b7280"],
      };

    case "catppuccin":
      return {
        isDark,
        textColor: isDark ? "#cdd6f4" : "#4c4f69",
        subtleTextColor: isDark ? "#a7aaba" : "#484a5a",
        gridLineColor: isDark ? "rgba(49, 50, 68, 0.7)" : "rgba(204, 208, 218, 0.7)",
        axisLineColor: isDark ? "#45475a" : "#bcc0cc",
        tooltipBg: isDark ? "#181825" : "#ffffff",
        tooltipBorder: isDark ? "#45475a" : "#ccd0da",
        tooltipText: isDark ? "#cdd6f4" : "#4c4f69",
        accentColor: isDark ? "#94e2d5" : "#179299",
        accentGradient: {
          start: isDark ? "rgba(148, 226, 213, 0.45)" : "rgba(23, 146, 153, 0.35)",
          end: isDark ? "rgba(148, 226, 213, 0.0)" : "rgba(23, 146, 153, 0.0)",
        },
        positiveColor: isDark ? "#a6e3a1" : "#40a02b",
        negativeColor: isDark ? "#f38ba8" : "#d20f39",
        neutralColor: isDark ? "#9399b2" : "#7c7f93",
        palette: isDark
          ? ["#94e2d5", "#a6e3a1", "#89b4fa", "#fab387", "#f38ba8", "#cba6f7", "#f9e2af", "#9399b2"]
          : ["#179299", "#40a02b", "#1e66f5", "#fe640b", "#d20f39", "#8839ef", "#df8e1d", "#7c7f93"],
      };

    case "nord":
      return {
        isDark,
        textColor: isDark ? "#d8dee9" : "#2e3440",
        subtleTextColor: isDark ? "#d6dae1" : "#414b5a",
        gridLineColor: isDark ? "rgba(76, 86, 106, 0.4)" : "rgba(216, 222, 233, 0.8)",
        axisLineColor: isDark ? "#4c566a" : "#c0c8d4",
        tooltipBg: isDark ? "#2e3440" : "#ffffff",
        tooltipBorder: isDark ? "#4c566a" : "#d8dee9",
        tooltipText: isDark ? "#eceff4" : "#2e3440",
        accentColor: isDark ? "#88c0d0" : "#5e81ac",
        accentGradient: {
          start: isDark ? "rgba(136, 192, 208, 0.45)" : "rgba(94, 129, 172, 0.35)",
          end: isDark ? "rgba(136, 192, 208, 0.0)" : "rgba(94, 129, 172, 0.0)",
        },
        positiveColor: isDark ? "#a3be8c" : "#4c8d5c",
        negativeColor: isDark ? "#bf616a" : "#993240",
        neutralColor: isDark ? "#d8dee9" : "#4c566a",
        palette: isDark
          ? ["#88c0d0", "#81a1c1", "#a3be8c", "#ebcb8b", "#bf616a", "#b48ead", "#8fbcbb", "#d8dee9"]
          : ["#5e81ac", "#88c0d0", "#4c8d5c", "#d08770", "#993240", "#b48ead", "#5e81ac", "#4c566a"],
      };

    case "gruvbox":
      return {
        isDark,
        textColor: isDark ? "#ebdbb2" : "#3c3836",
        subtleTextColor: isDark ? "#c7bdb3" : "#4c423b",
        gridLineColor: isDark ? "rgba(80, 73, 69, 0.6)" : "rgba(213, 196, 161, 0.8)",
        axisLineColor: isDark ? "#504945" : "#bdae93",
        tooltipBg: isDark ? "#282828" : "#fbf1c7",
        tooltipBorder: isDark ? "#689d6a" : "#bdae93",
        tooltipText: isDark ? "#fbf1c7" : "#282828",
        accentColor: isDark ? "#689d6a" : "#427b58",
        accentGradient: {
          start: isDark ? "rgba(104, 157, 106, 0.45)" : "rgba(66, 123, 88, 0.35)",
          end: isDark ? "rgba(104, 157, 106, 0.0)" : "rgba(66, 123, 88, 0.0)",
        },
        positiveColor: isDark ? "#b8bb26" : "#79740e",
        negativeColor: isDark ? "#fb4934" : "#cc241d",
        neutralColor: isDark ? "#a89984" : "#7c6f64",
        palette: isDark
          ? ["#689d6a", "#b8bb26", "#83a598", "#fabd2f", "#fb4934", "#d3869b", "#8ec07c", "#a89984"]
          : ["#427b58", "#79740e", "#076678", "#b57614", "#cc241d", "#8f3f71", "#427b58", "#7c6f64"],
      };

    case "tokyo-night":
      return {
        isDark,
        textColor: isDark ? "#c0caf5" : "#343b58",
        subtleTextColor: isDark ? "#a8aecd" : "#3c3f4d",
        gridLineColor: isDark ? "rgba(41, 46, 66, 0.8)" : "rgba(207, 213, 226, 0.8)",
        axisLineColor: isDark ? "#414868" : "#cfd5e2",
        tooltipBg: isDark ? "#1f2335" : "#ffffff",
        tooltipBorder: isDark ? "#7dcfff" : "#cfd5e2",
        tooltipText: isDark ? "#c0caf5" : "#343b58",
        accentColor: isDark ? "#7dcfff" : "#006cb8",
        accentGradient: {
          start: isDark ? "rgba(125, 207, 255, 0.45)" : "rgba(0, 108, 184, 0.35)",
          end: isDark ? "rgba(125, 207, 255, 0.0)" : "rgba(0, 108, 184, 0.0)",
        },
        positiveColor: isDark ? "#73daca" : "#38a89d",
        negativeColor: isDark ? "#f7768e" : "#8c4351",
        neutralColor: isDark ? "#565f89" : "#565a6e",
        palette: isDark
          ? ["#7dcfff", "#73daca", "#7aa2f7", "#e0af68", "#f7768e", "#bb9af7", "#2ac3de", "#9aa5ce"]
          : ["#006cb8", "#38a89d", "#2e5cb8", "#8f5e15", "#8c4351", "#7847ba", "#118294", "#565a6e"],
      };

    case "dracula":
      return {
        isDark,
        textColor: isDark ? "#f8f8f2" : "#282a36",
        subtleTextColor: isDark ? "#bec9e7" : "#3e496d",
        gridLineColor: isDark ? "rgba(68, 71, 90, 0.6)" : "rgba(216, 216, 210, 0.7)",
        axisLineColor: isDark ? "#6272a4" : "#b8b8b0",
        tooltipBg: isDark ? "#282a36" : "#ffffff",
        tooltipBorder: isDark ? "#6272a4" : "#b8b8b0",
        tooltipText: isDark ? "#f8f8f2" : "#282a36",
        accentColor: isDark ? "#50fa7b" : "#28a745",
        accentGradient: {
          start: isDark ? "rgba(80, 250, 123, 0.45)" : "rgba(40, 167, 69, 0.35)",
          end: isDark ? "rgba(80, 250, 123, 0.0)" : "rgba(40, 167, 69, 0.0)",
        },
        positiveColor: isDark ? "#50fa7b" : "#28a745",
        negativeColor: isDark ? "#ff5555" : "#dc3545",
        neutralColor: isDark ? "#6272a4" : "#6272a4",
        palette: isDark
          ? ["#50fa7b", "#8be9fd", "#f1fa8c", "#ffb86c", "#ff5555", "#bd93f9", "#ff79c6", "#6272a4"]
          : ["#28a745", "#17a2b8", "#d39e00", "#e07a10", "#dc3545", "#6f42c1", "#e83e8c", "#6272a4"],
      };

    case "folio-emerald":
    default:
      return {
        isDark,
        textColor: isDark ? "#b5ada1" : "#554d44",
        subtleTextColor: isDark ? "#b4ada4" : "#554d44",
        gridLineColor: isDark ? "rgba(236, 230, 221, 0.06)" : "rgba(42, 36, 31, 0.07)",
        axisLineColor: isDark ? "rgba(236, 230, 221, 0.12)" : "rgba(42, 36, 31, 0.14)",
        tooltipBg: isDark ? "#2d2824" : "#fffdf9",
        tooltipBorder: isDark ? "rgba(236, 230, 221, 0.11)" : "rgba(42, 36, 31, 0.14)",
        tooltipText: isDark ? "#ece6dd" : "#2a241f",
        accentColor: isDark ? "#3fae86" : "#2b7155",
        accentGradient: {
          start: isDark ? "rgba(63, 174, 134, 0.16)" : "rgba(43, 113, 85, 0.1)",
          end: isDark ? "rgba(63, 174, 134, 0.0)" : "rgba(43, 113, 85, 0.0)",
        },
        positiveColor: isDark ? "#5bbf8a" : "#2a7449",
        negativeColor: isDark ? "#e2725b" : "#b4452f",
        neutralColor: isDark ? "#968c80" : "#6f6458",
        // Accent leads; the rest are muted, distinguishable tones for share charts.
        palette: isDark
          ? ["#3fae86", "#7c9cbf", "#d1a35e", "#a08fa8", "#c27d6e", "#6fa8a0", "#b3aa9e", "#6b625a"]
          : ["#2b7155", "#4f6f94", "#9a6a2a", "#76678a", "#a3533f", "#3f7f77", "#6f6458", "#b5a998"],
      };
  }
};
