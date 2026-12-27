// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// V5 (ii), the rules:
//  - a ridge roof that makes a valley with the slope of walls in one line is not past that slope;
//  - a face over that slope with no valley is past it, by the whole area it is over (a zone that comes to a point counts).
import { describe, expect, it } from 'vitest';
import { fitRoof, roofSteps, type FitRoofInput } from '../fitRoof';
import { validateRoof } from '../roofValid';
import { NAMED_ROOFS } from './roofValidCases';

const at = (s: string) => s.split('|').map((q) => { const [x, y] = q.trim().split(',').map(Number); return { x: x!, y: y! }; });
const faults = (input: FitRoofInput) => {
  const fit = fitRoof(input);
  return 'problem' in fit ? [fit.problem] : validateRoof(input, fit.faces).map((f) => f.kind);
};

// A house with a wing on its front wall, the wing's sides gable walls and its end eaves, turned on the wall. The wing's
// side slope runs in behind the opening between the two front walls and meets the front slope in a valley that falls to
// the inside corner. Main (98ed3ba40) drew both sound.
const WING_20: FitRoofInput = { ring: at('0,0 | 1.55,0 | .61,-2.58 | 5.51,-4.37 | 7.1,0 | 10.75,0 | 10.75,8.45 | 5.38,8.45 | 5.38,9.95 | 0,9.95'), edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 35 };
const WING_15: FitRoofInput = { ring: at('0,0 | 3.8,0 | 5.13,-4.95 | 12.59,-2.95 | 11.8,0 | 12.65,0 | 18.63,10.36 | 14.3,12.86 | 12.65,10 | 0,10'), edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable', 'abuts', 'eaves', 'eaves'], pitch: 40 };

/**
 * The reviewer's family: a rectangle with a gable-sided wing turned up to 30 degrees (in steps of 2.5) on its front wall,
 * the house's two end walls eaves or gable. Seeded, so the plans are the same in every run.
 */
function turnedWings(count: number, seed: number): Array<{ deg: number; input: FitRoofInput }> {
  let s = seed;
  const r = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const q = (a: number, b: number) => Math.round((a + r() * (b - a)) * 20) / 20;
  const cm = (v: number) => Math.round(v * 100) / 100;
  const out: Array<{ deg: number; input: FitRoofInput }> = [];
  while (out.length < count) {
    const [W, D, a, d] = [q(8, 14), q(6, 11), q(1, 5), q(2, 5)];
    const b = q(5, W - 0.5);
    const deg = Math.round(r() * 24 - 12) * 2.5 + 0;
    const gables = [r() < 0.3, r() < 0.3];
    const pitch = [30, 35, 40, 45][Math.floor(r() * 4)]!;
    if (b - a < 2.5 || b > W - 0.5) continue;
    const t = (deg * Math.PI) / 180;
    const run = (b - a) * Math.sin(t);
    const [d0, d1] = [d + Math.max(0, run), d + Math.max(0, -run)];
    const ring = [[0, 0], [a, 0], [a + Math.sin(t) * d0, -Math.cos(t) * d0], [b + Math.sin(t) * d1, -Math.cos(t) * d1], [b, 0], [W, 0], [W, D], [0, D]].map(([x, y]) => ({ x: cm(x!), y: cm(y!) }));
    out.push({ deg, input: { ring, edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', gables[0] ? 'gable' : 'eaves', 'eaves', gables[1] ? 'gable' : 'eaves'], pitch } });
  }
  return out;
}

describe('V5 (ii): a wing\'s ridge roof that makes a valley with the front slope', () => {
  it('is not past the front slope: the wing turned 20 degrees, and the wing turned 15 degrees', () => {
    expect(faults(WING_20)).toEqual([]);
    expect(faults(WING_15)).toEqual([]);
  });

  it('is not past it where the ridge\'s end comes in behind the opening too', () => {
    // Turned 17.5 degrees at 45 degrees pitch: the ridge ends 0.19 m behind the front wall's line, so the wing's own slope
    // (the other side of its ridge) is over the front slope there, 0.06 m².
    expect(faults({ ring: at('0,0 | 1.75,0 | 3.13,-4.38 | 10.68,-2 | 10.05,0 | 12.7,0 | 12.7,6.5 | 0,6.5'), edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 45 })).toEqual([]);
  });

  it('draws every plan of the turned-wing family that main drew sound as sound, no higher and with no more step; and every plan turned 5 degrees or more', () => {
    const plans = turnedWings(60, 7);
    const drawn = plans.map(({ input }) => {
      const fit = fitRoof(input);
      if ('problem' in fit) return { faults: fit.problem, top: 0, step: 0 };
      const step = roofSteps(fit.faces).reduce((sum, s) => sum + Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) * ((s.top[0]!.h + s.top[s.top.length - 1]!.h - s.bottom[0]!.h - s.bottom[s.bottom.length - 1]!.h) / 2), 0);
      return { faults: validateRoof(input, fit.faces).map((f) => f.kind).join('+'), top: Math.max(...fit.faces.flatMap((f) => f.ring.map((p) => p.z))), step };
    });
    // Main (98ed3ba40): each plan it drew sound, with its roof's top (m) and the area of its steps (m²).
    const main = [[4, 2.41, 0.06], [6, 4.65, 0.14], [8, 4.11, 0.04], [11, 5.47, 0.01], [14, 1.98, 0.38], [15, 4.03, 0.05], [18, 4, 0.08], [19, 4.59, 0.11], [21, 5.4, 0.12], [22, 3, 0.07], [27, 2.51, 0.16],
      [29, 3.06, 0.05], [31, 2.76, 0.02], [34, 3.9, 0.04], [35, 4.07, 0.3], [42, 3, 0.41], [46, 2.27, 0.13], [47, 4, 0.09], [48, 2.4, 0.02], [53, 4.22, 0.07], [54, 4.9, 0.08]] as const;
    for (const [k, top, step] of main) {
      expect([k, drawn[k]!.faults]).toEqual([k, '']);
      expect([k, drawn[k]!.top < top + 0.3, drawn[k]!.step < step + 0.3]).toEqual([k, true, true]);
    }
    // A wing square to the wall or turned 2.5 degrees has a level valley, or none: not this rule's.
    for (const [k, { deg }] of plans.entries()) if (Math.abs(deg) >= 5) expect([k, deg, drawn[k]!.faults]).toEqual([k, deg, '']);
  });

  it('reads a face over the front slope with no valley as past it, by all the area it is over', () => {
    // The wing turned 20 degrees, its side slope drawn on the slope of the wing's end wall instead: it stands over the front
    // slope behind the opening, with a step where the valley was. The part of it behind the front walls' line is the
    // triangle (1.55, 0), (7.1, 0), (1.885, 0.919): 2.55 m². The zone there comes to a point at each inside corner.
    const fit = fitRoof(WING_20);
    if ('problem' in fit) throw new Error(fit.problem);
    const [a, b] = [WING_20.ring[2]!, WING_20.ring[3]!];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const up = (p: { x: number; y: number }) => Math.tan((35 * Math.PI) / 180) * ((p.x - a.x) * (-(b.y - a.y) / l) + (p.y - a.y) * ((b.x - a.x) / l));
    const side = fit.faces.find((f) => f.edge === 3)!;
    const lifted = fit.faces.map((f) => (f === side ? { ...f, edge: 2, ring: f.ring.map((p) => ({ ...p, z: up(p) })) } : f));
    const past = validateRoof(WING_20, lifted).find((f) => f.kind === 'past')!;
    expect(past.why).toBe('the slope goes past the ridge, over the slope of walls in one line');
    expect(past.area).toBeCloseTo((0.919 * (7.1 - 1.55)) / 2, 1);
  });

  it('still reads a strip carried across the house from a part\'s end wall as past', () => {
    const t1 = NAMED_ROOFS.find((r) => r.name === 'review t1 (T at 45, step 3.8)' && r.fit === '45-degree branch')!;
    expect(validateRoof(t1.input, t1.faces).map((f) => f.kind)).toEqual(['past']);
  });
});

/**
 * The reviewer's second family: the same wing 4 to 6.5 m wide, turned 5 to 40 degrees, flush with the corner of the house
 * (its far side wall starts at the house's corner). Seeded.
 */
function flushWings(count: number, seed: number): FitRoofInput[] {
  let s = seed;
  const r = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const u = (a: number, b: number) => a + r() * (b - a);
  const cm = (v: number) => Math.round(v * 100) / 100;
  return Array.from({ length: count }, () => {
    const [L, D, w, d] = [u(9, 14), u(6, 9), u(4, 6.5), u(1, 3)];
    const t = ((r() < 0.5 ? -1 : 1) * u(5, 40) * Math.PI) / 180;
    const run = w * Math.sin(t);
    const [d0, d1] = [d + Math.max(0, run), d + Math.max(0, -run)];
    const ring = [[0, 0], [L - w, 0], [L - w + Math.sin(t) * d0, -Math.cos(t) * d0], [L + Math.sin(t) * d1, -Math.cos(t) * d1], [L, 0], [L, D], [0, D]].map(([x, y]) => ({ x: cm(x!), y: cm(y!) }));
    return { ring, edges: ['eaves', 'gable', 'eaves', 'gable', r() < 0.5 ? 'gable' : 'eaves', 'eaves', r() < 0.5 ? 'gable' : 'eaves'], pitch: [30, 35, 40, 45, 50][Math.floor(r() * 5)]! };
  });
}

describe('the roof drawn of those that pass the check', () => {
  const top = (fit: { faces: Array<{ ring: Array<{ z: number }> }> }) => Math.max(...fit.faces.flatMap((f) => f.ring.map((p) => p.z)));
  const steps = (fit: { faces: Parameters<typeof roofSteps>[0] }) => roofSteps(fit.faces).reduce((sum, s) => sum + Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) * ((s.top[0]!.h + s.top[s.top.length - 1]!.h - s.bottom[0]!.h - s.bottom[s.bottom.length - 1]!.h) / 2), 0);

  it('is not a roof 2.8 m higher with 13 m² of step inside the house, for its level ridge', () => {
    // A wing 4.8 m wide turned 31 degrees, flush with the corner, at 50 degrees pitch. One roof carries the house's front
    // slope on over the wing's opening to a level ridge 8.03 m up, with a wall 13.3 m² above the wing's roof; another
    // joins the wing's roof to the house's at 5.22 m, with 1.7 m² of step. Both pass the check.
    const input: FitRoofInput = { ring: at('0,0 | 6.96,0 | 9.2,-3.76 | 13.32,-1.31 | 12.53,0 | 12.53,8.76 | 0,8.76'), edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable'], pitch: 50 };
    const fit = fitRoof(input);
    if ('problem' in fit) throw new Error(fit.problem);
    expect(validateRoof(input, fit.faces)).toEqual([]);
    expect(top(fit)).toBeCloseTo(5.22, 1);
    expect(steps(fit)).toBeLessThan(2);
  });

  it('is never more than a fifth higher than a roof of another cut that passes, on the flush-corner family; but a first roof with level ridges and no step is drawn', () => {
    // The exception (`own` in fitRoof): the fit's first roof, sound with level ridges and no step, is drawn before the
    // order is read. Here it is 4.14 m high, and another cut's roof 3.43 m.
    const level: FitRoofInput = { ring: at('0,0 | 11.85,0 | 11.85,1.65 | 13.4,1.65 | 13.4,7.25 | 4.9,7.25 | 4.9,5.75 | 0,5.75'), edges: ['eaves', 'eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 50 };
    const first = fitRoof(level);
    if ('problem' in first) throw new Error(first.problem);
    expect(validateRoof(level, first.faces)).toEqual([]);
    expect(top(first)).toBeCloseTo(4.14, 1);
    let read = 0;
    for (const input of flushWings(40, 3)) {
      const own = fitRoof(input);
      if ('problem' in own || validateRoof(input, own.faces).length) continue;
      for (let k = 0; k < own.junctions; k += 1) {
        const cut = fitRoof({ ...input, junction: k });
        if ('problem' in cut || validateRoof(input, cut.faces).length) continue;
        read += 1;
        expect([JSON.stringify(input.ring), top(own) <= 1.2 * top(cut) + 0.01]).toEqual([JSON.stringify(input.ring), true]);
      }
    }
    expect(read).toBeGreaterThan(40);
  });
});

/**
 * A house with a part 0.6 to 6 m wide at each end, its front wall set back from the body's: the two parts' front walls
 * are in line, or up to 0.3 m out of line. Each at one of 24 bearings, stored to the centimetre. Seeded.
 */
function partAtEachEnd(count: number, seed: number): FitRoofInput[] {
  let s = seed;
  const r = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const q = (a: number, b: number) => Math.round((a + r() * (b - a)) * 20) / 20;
  const out: FitRoofInput[] = [];
  while (out.length < count) {
    const [W, D, wl, wr, sl] = [q(7, 13), q(5, 8), q(0.6, 6), q(0.6, 6), q(0.5, 3)];
    const sr = sl + [0, 0.1, 0.2, 0.3][Math.floor(r() * 4)]!;
    const [bl, br] = [r() < 0.5 ? 0 : q(0.3, 1), r() < 0.5 ? 0 : q(0.3, 1)];
    const [deg, pitch] = [Math.floor(r() * 24) * 15, [30, 35, 40, 45][Math.floor(r() * 4)]!];
    if (D - sr - br < 2) continue;
    const corners: Array<[number, number, FitRoofInput['edges'][number]]> = [
      [0, 0, 'eaves'], [W, 0, 'gable'], [W, sr, 'eaves'], [W + wr, sr, 'gable'], [W + wr, D - br, 'eaves'], ...(br ? [[W, D - br, 'gable'] as [number, number, 'gable']] : []),
      [W, D, 'eaves'], ...(bl ? [[0, D, 'gable'] as [number, number, 'gable']] : [[0, D, 'eaves'] as [number, number, 'eaves']]), [-wl, D - bl, 'gable'], [-wl, sl, 'eaves'], [0, sl, 'gable'],
    ];
    const [c, sn] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    out.push({ ring: corners.map(([x, y]) => ({ x: Math.round((x * c - y * sn) * 100) / 100, y: Math.round((x * sn + y * c) * 100) / 100 })), edges: corners.map((p) => p[2]), pitch });
  }
  return out;
}

describe('V5 (ii): the roof of a body that can stand between walls in line is not past their slope', () => {
  const IN_LINE = 'the slope goes past the ridge, over the slope of walls in one line';

  it('passes the roof of a house with a part set back at each end, the parts\' front walls 20 cm out of line', () => {
    // The outline puts the two short front walls, 9 m apart, on one line. The body between them stands 2.55 m forward
    // under its own ridge roof: its front slope is over no slope of theirs.
    const input: FitRoofInput = { ring: at('0,0 | 8.75,0 | 8.75,2.75 | 9.55,2.75 | 9.55,5.75 | 8.75,5.75 | 8.75,6.15 | 0,6.15 | -.6,6.15 | -.6,2.55 | 0,2.55'), edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35 };
    const fit = fitRoof(input);
    if ('problem' in fit) throw new Error(fit.problem);
    expect(validateRoof(input, fit.faces)).toEqual([]);
    // The same with the two walls in one line to the millimetre.
    const inLine = { ...input, ring: input.ring.map((p) => (p.y === 2.75 ? { ...p, y: 2.55 } : p)) };
    const fit2 = fitRoof(inLine);
    if ('problem' in fit2) throw new Error(fit2.problem);
    expect(validateRoof(inLine, fit2.faces)).toEqual([]);
  });

  it('never reads the roof of the body between a part at each end as past the parts\' slope, at any bearing', () => {
    let sound = 0;
    for (const input of partAtEachEnd(60, 7)) {
      const fit = fitRoof(input);
      if ('problem' in fit) continue;
      const faults = validateRoof(input, fit.faces);
      expect([JSON.stringify(input.ring), faults.filter((f) => f.why === IN_LINE).length]).toEqual([JSON.stringify(input.ring), 0]);
      if (!faults.length) sound += 1;
    }
    expect(sound).toBeGreaterThan(40);
  });

  it('passes a slope carried from a part\'s eaves end over the house to the rear slope: the part is a body, the walls beside it two parts set back', () => {
    // 4 m wide and 3 m forward of a front 10 m long, sides gable and end eaves. One plan, two readings: a wing on the
    // front slope, or a narrow body with a part set back at each side. The roof is right for the second, so the check
    // passes it; which roof the fit draws there is its order of choice (not much higher, then the least step).
    const t = Math.tan((35 * Math.PI) / 180);
    const input: FitRoofInput = { ring: at('0,0 | 3,0 | 3,-3 | 7,-3 | 7,0 | 10,0 | 10,8 | 0,8'), edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35 };
    const face = (edge: number, ...ring: Array<[number, number, number]>) => ({ edge, upper: false, pitch: 35, ring: ring.map(([x, y, z]) => ({ x, y, z: z * t })) });
    const faces = [
      face(0, [0, 0, 0], [3, 0, 0], [3, 4, 4], [0, 4, 4]), face(4, [7, 0, 0], [10, 0, 0], [10, 4, 4], [7, 4, 4]), face(2, [3, -3, 0], [7, -3, 0], [7, 2.5, 5.5], [3, 2.5, 5.5]),
      face(6, [10, 8, 0], [0, 8, 0], [0, 4, 4], [3, 4, 4], [3, 2.5, 5.5], [7, 2.5, 5.5], [7, 4, 4], [10, 4, 4]),
    ];
    expect(validateRoof(input, faces).filter((f) => f.why === IN_LINE)).toEqual([]);
  });
});
