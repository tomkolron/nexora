// Design tokens (Nexora v6). One dark theme; every screen reads its colors,
// fonts and shadows from here so the accent can change in one place.

export const T = {
  bg: '#151419',
  bgSunken: '#121116',
  surface: '#1c1b21',
  surface2: '#25242b',
  surfaceActive: '#24232a',
  chip: '#292830',
  hairline: '#27262d',
  border: '#2d2c33',
  borderStrong: '#3b3a43',
  trackOff: '#34333b',
  range: '#4a4852',
  text: '#e6e4ec',
  textOnTint: '#f4f2f8',
  text2: '#c4c1cc',
  muted: '#938f9e',
  muted2: '#85818e',
  faint: '#6a6775',
  chartLine: '#d6d3de',
  inkOnAccent: '#16141c',
  accent: '#b197fc',
  online: '#7ccf9a',
  reconnecting: '#9db4d6',
  danger: '#f08a7a',
  warn: '#e8c172',
} as const;

export const FONT = {
  display: 'var(--font-bricolage), "Bricolage Grotesque", system-ui, sans-serif',
  ui: 'var(--font-onest), Onest, system-ui, sans-serif',
  mono: 'var(--font-geist-mono), "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
} as const;

export const SHADOW = {
  popover: '0 18px 40px rgba(0,0,0,.5)',
  modal: '0 30px 80px rgba(0,0,0,.5)',
  fab: '0 10px 28px rgba(0,0,0,.45), 0 2px 6px rgba(0,0,0,.3)',
} as const;

/** Wide layout (sidebar) from this viewport width; phones and small tablets below. */
export const WIDE_MIN = 900;

/** `round(a*t + b*(1-t))` per channel: a color mixed over a base. */
export function mix(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => Math.round(((pa >> shift) & 255) * t + ((pb >> shift) & 255) * (1 - t));
  return `#${[16, 8, 0].map(s => ch(s).toString(16).padStart(2, '0')).join('')}`;
}

/** `#rrggbb` at an alpha, as rgba(). */
export function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** A lit light tile: accent at 24% (fill) and 40% (border) over the surface. */
export const LIT_BG = mix(T.accent, T.surface, 0.24);
export const LIT_BORDER = mix(T.accent, T.surface, 0.4);

/** "HH:MM", 24-hour, in the given zone (the home's) or the browser's. */
export function clock(d: Date | number | string, timeZone?: string): string {
  return new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
}
