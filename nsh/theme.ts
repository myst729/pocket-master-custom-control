// 只从 shadcn-nsh 官方主题读取器取字体、间距、圆角、颜色；不写死任何设计值。
import { alpha, colors, font, metrics, shape, stroke } from "shadcn-nsh/theme";

export { alpha, colors, font, metrics, shape, stroke };

/**
 * 等宽字体栈：官方 `font.mono` 只是 CSS 泛型 `monospace`，Windows 上会落到 Courier New。
 * 这里按各平台优先挑选系统自带的现代等宽字体，最后仍以泛型 `monospace` 兜底，
 * 保证 macOS / Windows / Linux 都有良好的等宽字形且无需安装任何字体。
 */
export const monoFont =
  'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

export function typeStyle(role: Parameters<typeof font.size>[0]) {
  return {
    // 字体族必须显式来自主题 token：NSX 默认是 serif（Windows 上即宋体）。
    // font.sans = system-ui，Windows 落到 Segoe UI / 微软雅黑，符合 gallery 设计语言。
    fontFamily: font.sans,
    // 未指定颜色的文字默认取主题前景色，避免深底上出现默认深色字。
    color: colors.foreground,
    fontSize: font.size(role),
    lineHeight: font.lineHeight(role),
    fontWeight: font.weight(role),
    letterSpacing: font.letterSpacing(role),
  };
}

/** 页面区块间距（metrics.density.gap）。 */
export function gap() {
  return metrics.density.gap;
}

/** 页面内边距（metrics.density.pad）。 */
export function pad() {
  return metrics.density.pad;
}

/** 控件内部间距（metrics.control.gap）。 */
export function controlGap() {
  return metrics.control.gap;
}

/** 一行：水平排列、垂直居中。 */
export function rowStyle(gapValue = controlGap()) {
  return {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: gapValue,
  };
}
