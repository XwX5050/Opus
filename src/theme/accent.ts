import type { ResolvedTheme } from "./preferences";

/** Only opaque sRGB hex colors are persisted. Missing means neutral. */
export const normalizeAccentColor = (value: unknown): string | undefined =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value.toUpperCase()
    : undefined;

const channels = (hex: string) =>
  [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

const mix = (from: string, to: string, weight: number) => {
  const target = channels(to);
  return "#" + channels(from).map((c, i) =>
    Math.round(c + (target[i] - c) * weight).toString(16).padStart(2, "0"),
  ).join("").toUpperCase();
};

const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map(c => {
    const v = c / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
};

const white = "#FFFFFF";
const black = "#000000";

// Move only as far towards white or black as needed. Check the rounded
// 8-bit values that are actually painted, including the last search step.
function legible(color: string, background: string, lighter: boolean, ratio = 4.5) {
  const base = luminance(background) + .05;
  const meets = (hex: string) => {
    const value = luminance(hex) + .05;
    return lighter ? value >= base * ratio : base >= value * ratio;
  };
  if (meets(color)) return color;
  const end = lighter ? white : black;
  let lo = 0, hi = 1;
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    if (meets(mix(color, end, mid))) hi = mid;
    else lo = mid;
  }
  return mix(color, end, hi);
}

/** Keep the user's seed unchanged across light, dark and system switches.
 * The selected row is the least contrasting surface for foreground ink. */
export function accentTokens(seed: string, theme: ResolvedTheme): Record<string, string> {
  const dark = theme === "dark";
  const tint = legible(seed, dark ? "#292929" : "#F5F5F5", dark);
  const active = mix(dark ? "#282828" : "#F7F7F7", tint, .15);
  const ink = legible(seed, active, dark);
  // White labels need a dark fill, even for a very pale seed.
  const fill = legible(dark ? legible(seed, "#292929", true, 2.6) : seed, white, false);
  const alpha = (opacity: number) => `rgba(${channels(ink).join(", ")}, ${opacity})`;
  return {
    "--surface-panel": mix(dark ? "#1D1D1D" : "#FCFCFC", tint, .035),
    "--surface-hover": mix(dark ? "#262626" : "#F9F9F9", tint, .08),
    "--surface-active": active,
    "--text-muted": legible(dark ? "#A6A6A6" : "#646464", active, dark),
    "--accent": ink,
    "--accent-hover": mix(ink, dark ? white : black, .16),
    "--accent-soft": alpha(dark ? .18 : .12),
    "--accent-strong": fill,
    "--accent-strong-hover": mix(fill, luminance(fill) < .1 ? white : black, .1),
    "--accent-strong-active": mix(fill, black, .2),
    "--focus-ring": legible(seed, active, dark, 3),
    "--selection": alpha(dark ? .25 : .18),
  };
}
