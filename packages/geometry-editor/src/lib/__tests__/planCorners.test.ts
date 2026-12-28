// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { OPS, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { findPlanCorners, nearestPlanCorner, PLAN_CORNER_SIZE, readPlanLines, type PlanCorners } from '../planCorners';
import { planPdf } from './support/planPdf';

// 1 m is 50 picture pixels, so 25 PDF points.
const PX_PER_M = 50;

const pointsOf = (plan: PlanCorners) => Array.from({ length: plan.length / PLAN_CORNER_SIZE }, (_, i) => [...plan.subarray(i * PLAN_CORNER_SIZE, i * PLAN_CORNER_SIZE + 2)]);

async function readCorners(page: Parameters<typeof planPdf>[0]) {
  const pdf = await getDocument({ data: planPdf(page), verbosity: 0 }).promise;
  const { lines, pictureShare } = await readPlanLines(pdf as never, 1, OPS);
  const plan = findPlanCorners(lines, PX_PER_M);
  const points = pointsOf(plan).map(([x, y]) => [Math.round(x), Math.round(y)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { plan, points, pictureShare };
}

describe('plan corners', () => {
  it('reads an upright page, and the same page turned as it is shown', async () => {
    const content = '50 50 100 75 re S';
    expect((await readCorners({ content })).points).toEqual([[100, 350], [100, 500], [300, 350], [300, 500]]);
    // Turned a quarter clockwise: PDF (x, y) is shown at (y, x).
    expect((await readCorners({ content, rotate: 90 })).points).toEqual([[100, 100], [100, 300], [250, 100], [250, 300]]);
  });

  it('follows nested transforms and cuts a form at its edge', async () => {
    // The form goes to (100, 100), then doubles: its rectangle runs past the form's 100 point box.
    const { points } = await readCorners({ content: 'q 1.5 0 0 1.5 0 0 cm /F1 Do Q', form: '20 20 200 40 re S' });
    // x 1.5 * 120 = 180 points; y 1.5 * 120 and 1.5 * 160. The right-hand side is outside the box.
    expect(points).toEqual([[360, 120], [360, 240]]);
  });

  it('leaves out hatching, clipped, hidden and white lines, short marks and near-parallel lines', async () => {
    const wall = '50 50 m 150 50 l 150 100 l S';
    const hatching = Array.from({ length: 8 }, (_, i) => `${60 + i * 4} 50 m ${60 + i * 4} 80 l S`).join(' ');
    const clipped = 'q 0 0 20 20 re W n 200 200 50 50 re S Q';
    const hidden = '/OC /Off BDC 200 200 50 50 re S EMC';
    const white = 'q 1 G 200 200 50 50 re S Q';
    const short = '300 200 2 2 re S';
    const nearParallel = '200 50 m 250 50 l 300 55 l S';
    const { points } = await readCorners({ content: [wall, hatching, clipped, hidden, white, short, nearParallel].join('\n') });
    expect(points).toEqual([[300, 500]]);
  });

  it('finds where a wall meets the middle of another, and needs 0.3 m and 0.1 m', async () => {
    const { points } = await readCorners({ content: '50 50 m 150 50 l S 100 50 m 100 53 l S 120 50 m 120 52 l S' });
    expect(points).toEqual([[200, 500]]);
  });

  it('reads a scan as a picture with no corners', async () => {
    const { points, pictureShare } = await readCorners({ content: 'q 400 0 0 300 0 0 cm /Im1 Do Q' });
    expect(points).toEqual([]);
    expect(pictureShare).toBeCloseTo(1);
  });

  it('places a corner where the overlay is, after a move and a rescale', async () => {
    const { plan } = await readCorners({ content: '50 50 100 75 re S' });
    const at = (placement: Parameters<typeof nearestPlanCorner>[1], x: number, y: number) =>
      nearestPlanCorner(plan, placement, { x, y }, 0.2);
    const first = at({ pos_m: { x: 0, y: 0 }, pxPerM: 50 }, 2.1, -7.05);
    expect(first?.point.x).toBeCloseTo(2);
    expect(first?.point.y).toBeCloseTo(-7);
    expect(first?.lines.map(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y)).sort()).toEqual([expect.closeTo(3), expect.closeTo(4)]);
    expect(at({ pos_m: { x: 0, y: 0 }, pxPerM: 50 }, 2.3, -7)).toBeNull();
    expect(at({ pos_m: { x: 10, y: 5 }, pxPerM: 50 }, 12, -2)?.point.x).toBeCloseTo(12);
    expect(at({ pos_m: { x: 0, y: 0 }, pxPerM: 100 }, 1, -3.5)?.point.y).toBeCloseTo(-3.5);
  });

  it('searches a page of 150,000 even dashes, which compared each with each took over half a minute', () => {
    const lines = Float64Array.from({ length: 150_000 * 4 }, (_, i) => {
      const dash = i >> 2;
      return [(dash % 230) * 10, Math.floor(dash / 230) * 2.5, (dash % 230) * 10 + 6, Math.floor(dash / 230) * 2.5][i & 3];
    });
    const started = performance.now();
    expect(findPlanCorners(lines, PX_PER_M)).toHaveLength(0);
    expect(performance.now() - started).toBeLessThan(8_000);
  });
});
