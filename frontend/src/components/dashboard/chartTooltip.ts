import type { ChartThemeTokens } from "../../hooks/useChartTheme";

/** The box every dashboard chart's tooltip is drawn in. */
export const chartTooltip = (theme: ChartThemeTokens) => ({
  backgroundColor: theme.tooltipBg,
  borderColor: theme.tooltipBorder,
  borderWidth: 1,
  padding: [8, 12],
  extraCssText: "border-radius: 8px; box-shadow: none;",
  textStyle: { color: theme.tooltipText, fontSize: theme.labelFontSize, fontFamily: theme.fontFamily },
});
