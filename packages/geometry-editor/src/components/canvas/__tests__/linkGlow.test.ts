// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { LINK_GLOW } from '../elementRendererPalette';

const css = readFileSync(join(import.meta.dirname, '../../../design-system.css'), 'utf8');

/** CIE L*a*b* of a #rrggbb colour (D65). */
function lab(hex: string): [number, number, number] {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const f = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
  const y = f(r * 0.2126 + g * 0.7152 + b * 0.0722);
  const z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

it('the link glow is far from every element colour, so it shows on a window or an internal wall', () => {
  const glow = new RegExp(`${LINK_GLOW.cssVar}:\\s*(#[0-9a-f]{6})`, 'i').exec(css)?.[1];
  expect(glow?.toLowerCase()).toBe(LINK_GLOW.fallback);
  const strokes = [...css.matchAll(/--canvas-element-([\w-]+)-stroke:\s*(#[0-9a-f]{6})/gi)];
  expect(strokes.length).toBeGreaterThan(15);
  // ΔE 30: plainly a different colour side by side (the old glow was 4 from the internal wall).
  const near = strokes.filter(([, , hex]) => Math.hypot(...lab(glow!).map((v, i) => v - lab(hex!)[i]!)) < 30).map(([, name]) => name);
  expect(near).toEqual([]);
});
