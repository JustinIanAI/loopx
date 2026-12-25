import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PALETTES } from '../src/appearance.js';

type Rgba = [number, number, number, number];
type TokenMap = Record<string, string>;

const TEXT_CONTRAST_MIN = 4.5;
const CONTROL_CONTRAST_MIN = 3.0;
const SURFACE_TOKENS = ['--bg', '--sidebar', '--surface', '--surface-2'] as const;

function parseLiteralColor(raw: string): Rgba {
  const value = raw.trim().toLowerCase();
  if (value === 'transparent') return [0, 0, 0, 0];

  if (value.startsWith('#')) {
    let hex = value.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('');
    }
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        1,
      ];
    }
    if (hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        parseInt(hex.slice(6, 8), 16) / 255,
      ];
    }
  }

  const rgbaMatch = value.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/,
  );
  if (rgbaMatch) {
    return [
      Number(rgbaMatch[1]),
      Number(rgbaMatch[2]),
      Number(rgbaMatch[3]),
      rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    ];
  }

  throw new Error(`Unsupported CSS color literal: "${raw}"`);
}

function splitTopLevel(expr: string, delimiter = ','): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === delimiter && depth === 0) {
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function parseColorMixComponent(part: string): { colorExpr: string; pct: number | null } {
  // Matches "<color> <pct>%" or "<pct>% <color>" or "<color>"
  const trailing = part.match(/^(.+?)\s+([\d.]+)%$/);
  if (trailing) return { colorExpr: trailing[1].trim(), pct: Number(trailing[2]) };
  const leading = part.match(/^([\d.]+)%\s+(.+)$/);
  if (leading) return { colorExpr: leading[2].trim(), pct: Number(leading[1]) };
  return { colorExpr: part.trim(), pct: null };
}

/**
 * Evaluates CSS Color 5 `color-mix(in srgb, ...)` with premultiplied sRGB interpolation
 * and alpha multiplier normalization, matching browser rendering.
 */
function evaluateColorMix(inner: string, tokens: TokenMap, depth: number): Rgba {
  const args = splitTopLevel(inner, ',');
  assert.equal(args.length, 3, `Expected 3 arguments in color-mix(${inner})`);
  assert.equal(args[0].toLowerCase(), 'in srgb', `Expected "in srgb" in color-mix(${inner})`);

  const left = parseColorMixComponent(args[1]);
  const right = parseColorMixComponent(args[2]);

  let p1 = left.pct;
  let p2 = right.pct;
  if (p1 === null && p2 === null) {
    p1 = 50;
    p2 = 50;
  } else if (p1 === null && p2 !== null) {
    p1 = 100 - p2;
  } else if (p1 !== null && p2 === null) {
    p2 = 100 - p1;
  }

  let w1 = (p1 ?? 50) / 100;
  let w2 = (p2 ?? 50) / 100;
  let alphaMultiplier = 1;
  const sum = w1 + w2;
  if (sum === 0) return [0, 0, 0, 0];
  if (sum < 1) {
    alphaMultiplier = sum;
    w1 /= sum;
    w2 /= sum;
  } else if (sum > 1) {
    w1 /= sum;
    w2 /= sum;
  }

  const c1 = resolveColor(left.colorExpr, tokens, depth + 1);
  const c2 = resolveColor(right.colorExpr, tokens, depth + 1);

  const premulA = c1[3] * w1 + c2[3] * w2;
  if (premulA === 0) return [0, 0, 0, 0];

  const r = (c1[0] * c1[3] * w1 + c2[0] * c2[3] * w2) / premulA;
  const g = (c1[1] * c1[3] * w1 + c2[1] * c2[3] * w2) / premulA;
  const b = (c1[2] * c1[3] * w1 + c2[2] * c2[3] * w2) / premulA;
  return [r, g, b, premulA * alphaMultiplier];
}

function substituteVars(expr: string, tokens: TokenMap, depth: number): string {
  assert.ok(depth < 20, `Exceeded CSS var() resolution depth for "${expr}"`);
  let out = expr.trim();
  const varRe = /var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^()]+))?\s*\)/i;
  let guard = 0;
  while (varRe.test(out)) {
    guard++;
    assert.ok(guard < 30, `Cycle while resolving var() in "${expr}"`);
    out = out.replace(varRe, (_, name: string, fallback: string | undefined) => {
      if (tokens[name] !== undefined) return tokens[name];
      if (fallback !== undefined) return fallback.trim();
      throw new Error(`Unresolved CSS custom property "${name}" in "${expr}"`);
    });
  }
  return out;
}

function resolveColor(expr: string, tokens: TokenMap, depth = 0): Rgba {
  const expanded = substituteVars(expr, tokens, depth).trim();
  if (expanded.toLowerCase().startsWith('color-mix(') && expanded.endsWith(')')) {
    return evaluateColorMix(expanded.slice('color-mix('.length, -1), tokens, depth + 1);
  }
  return parseLiteralColor(expanded);
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ];
}

function round8Bit(color: Rgba): Rgba {
  return [Math.round(color[0]), Math.round(color[1]), Math.round(color[2]), color[3]];
}

function channelToLinear(channel255: number): number {
  const c = Math.max(0, Math.min(255, channel255)) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: Rgba): number {
  return (
    0.2126 * channelToLinear(rgb[0]) +
    0.7152 * channelToLinear(rgb[1]) +
    0.0722 * channelToLinear(rgb[2])
  );
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const effectiveFg = fg[3] < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Extracts custom properties declared inside a top-level or @media-nested CSS rule block.
 */
function parseDeclarations(body: string): TokenMap {
  const props: TokenMap = {};
  for (const line of body.split('\n')) {
    const match = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/);
    if (match) props[match[1]] = match[2].trim();
  }
  return props;
}

function extractBlock(css: string, pattern: RegExp, label: string): TokenMap {
  const match = css.match(pattern);
  assert.ok(match, `Could not find CSS block: ${label}`);
  return parseDeclarations(match[1]);
}

function extractOptionalBlock(css: string, pattern: RegExp): TokenMap {
  const match = css.match(pattern);
  return match ? parseDeclarations(match[1]) : {};
}

function resolvePaletteTokens(css: string, paletteId: string, theme: 'light' | 'dark'): TokenMap {
  const rootLight = extractBlock(
    css,
    /:root,\s*\[data-palette='paper'\]\s*\{([\s\S]*?)\n\}/,
    ":root, [data-palette='paper']",
  );
  const paperLight = extractBlock(
    css,
    /\}\n+\[data-palette='paper'\]\s*\{([\s\S]*?)\n\}/,
    "[data-palette='paper']",
  );
  const rootDark = extractBlock(
    css,
    /:root\[data-theme='dark'\],\s*\[data-palette='paper'\]\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/,
    ":root[data-theme='dark'], [data-palette='paper'][data-theme='dark']",
  );
  const derivedLight = extractBlock(
    css,
    /\[data-palette\]:not\(\[data-palette='paper'\]\)\s*\{([\s\S]*?)\n\}/,
    "[data-palette]:not([data-palette='paper'])",
  );
  const derivedDark = extractBlock(
    css,
    /\[data-palette\]:not\(\[data-palette='paper'\]\)\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/,
    "[data-palette]:not([data-palette='paper'])[data-theme='dark']",
  );

  if (paletteId === 'paper') {
    return theme === 'light' ? { ...rootLight, ...paperLight } : { ...rootLight, ...rootDark };
  }

  const paletteLight = extractBlock(
    css,
    new RegExp(`\\[data-palette='${paletteId}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`),
    `[data-palette='${paletteId}']`,
  );
  const paletteDark = extractBlock(
    css,
    new RegExp(`\\[data-palette='${paletteId}'\\]\\[data-theme='dark'\\]\\s*\\{([\\s\\S]*?)\\n\\}`),
    `[data-palette='${paletteId}'][data-theme='dark']`,
  );
  const pinLight = extractOptionalBlock(
    css,
    new RegExp(`\\[data-palette='${paletteId}'\\]:not\\(\\[data-palette='paper'\\]\\)\\s*\\{([\\s\\S]*?)\\n\\}`),
  );
  const pinDark = extractOptionalBlock(
    css,
    new RegExp(
      `\\[data-palette='${paletteId}'\\]\\[data-theme='dark'\\]:not\\(\\[data-palette='paper'\\]\\)\\s*\\{([\\s\\S]*?)\\n\\}`,
    ),
  );

  if (theme === 'light') {
    return { ...rootLight, ...paletteLight, ...derivedLight, ...pinLight };
  }
  // CSS specificity order in dark mode:
  // base dark -> palette dark (0,2,0) -> pinLight (0,2,0) -> derivedDark (0,3,0) -> pinDark (0,3,0)
  return {
    ...rootLight,
    ...rootDark,
    ...paletteLight,
    ...derivedLight,
    ...pinLight,
    ...paletteDark,
    ...derivedDark,
    ...pinDark,
  };
}

function assertThemeContrast(label: string, tokens: TokenMap): void {
  const surfaces = Object.fromEntries(
    SURFACE_TOKENS.map((name) => [name, round8Bit(resolveColor(`var(${name})`, tokens))]),
  ) as Record<(typeof SURFACE_TOKENS)[number], Rgba>;

  for (const fgToken of ['--text', '--muted', '--faint'] as const) {
    const fg = round8Bit(resolveColor(`var(${fgToken})`, tokens));
    for (const bgToken of SURFACE_TOKENS) {
      const ratio = contrastRatio(fg, surfaces[bgToken]);
      assert.ok(
        ratio >= TEXT_CONTRAST_MIN,
        `${label}: ${fgToken} on ${bgToken} contrast ${ratio.toFixed(2)}:1 is below ${TEXT_CONTRAST_MIN}:1`,
      );
    }
  }

  // Verify --muted on .sidebar-segment blended background: color-mix(in srgb, var(--active) 68%, transparent) over --sidebar
  const muted = round8Bit(resolveColor('var(--muted)', tokens));
  const segOverlay = resolveColor('color-mix(in srgb, var(--active) 68%, transparent)', tokens);
  const segBg = round8Bit(compositeOver(segOverlay, surfaces['--sidebar']));
  const segRatio = contrastRatio(muted, segBg);
  assert.ok(
    segRatio >= TEXT_CONTRAST_MIN,
    `${label}: --muted on .sidebar-segment background contrast ${segRatio.toFixed(2)}:1 is below ${TEXT_CONTRAST_MIN}:1`,
  );

  // Verify --accent-fg on --accent
  const accent = round8Bit(resolveColor('var(--accent)', tokens));
  const accentFg = round8Bit(resolveColor('var(--accent-fg)', tokens));
  const accentRatio = contrastRatio(accentFg, accent);
  assert.ok(
    accentRatio >= TEXT_CONTRAST_MIN,
    `${label}: --accent-fg on --accent contrast ${accentRatio.toFixed(2)}:1 is below ${TEXT_CONTRAST_MIN}:1`,
  );

  // Verify interactive control boundary token --control-border >= 3.0:1 against --surface and --bg
  const controlBorder = round8Bit(resolveColor('var(--control-border)', tokens));
  for (const bgToken of ['--surface', '--bg'] as const) {
    const borderRatio = contrastRatio(controlBorder, surfaces[bgToken]);
    assert.ok(
      borderRatio >= CONTROL_CONTRAST_MIN,
      `${label}: --control-border on ${bgToken} contrast ${borderRatio.toFixed(2)}:1 is below ${CONTROL_CONTRAST_MIN}:1`,
    );
  }
}

test('all 20 palette and theme pairs satisfy WCAG 2.2 AA text and non-text contrast', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const tokenHeader = css.slice(0, css.indexOf('/* ---------- Base ---------- */'));

  for (const { id } of PALETTES) {
    for (const theme of ['light', 'dark'] as const) {
      const tokens = resolvePaletteTokens(tokenHeader, id, theme);
      assertThemeContrast(`${id} (${theme})`, tokens);
    }
  }
});

test('prefers-color-scheme: dark :root fallback satisfies WCAG 2.2 AA contrast', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const tokenHeader = css.slice(0, css.indexOf('/* ---------- Base ---------- */'));
  const rootLight = extractBlock(
    tokenHeader,
    /:root,\s*\[data-palette='paper'\]\s*\{([\s\S]*?)\n\}/,
    ":root, [data-palette='paper']",
  );
  const mediaDark = extractBlock(
    tokenHeader,
    /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme='light'\]\)\s*\{([\s\S]*?)\n  \}/,
    "@media (prefers-color-scheme: dark) :root:not([data-theme='light'])",
  );
  assertThemeContrast('system-dark (:root)', { ...rootLight, ...mediaDark });
});

test('extensions inherit shared workbench contrast tokens without hardcoded hex overrides', () => {
  const boardCss = readFileSync(new URL('../../ext-board/src/board.css', import.meta.url), 'utf8');
  const checkMatch = boardCss.match(/\.ext-board-check\s*\{([\s\S]*?)\}/);
  assert.ok(checkMatch, '.ext-board-check rule exists in ext-board/src/board.css');
  assert.match(checkMatch[1], /border:\s*1\.5px\s+solid\s+var\(--control-border\);/);

  const memoryCss = readFileSync(new URL('../../ext-memory/src/memory.css', import.meta.url), 'utf8');
  assert.match(memoryCss, /\.memory-file-path\s*\{[^}]*color:\s*var\(--faint\);/);
  assert.match(memoryCss, /\.memory-detail-empty\s*\{[^}]*color:\s*var\(--faint\);/);
});
