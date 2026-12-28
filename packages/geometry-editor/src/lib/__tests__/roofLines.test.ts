// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fitRoof, type FitRoofInput, type RoofFitFace } from '../fitRoof';
import { outlineOf } from '../roofLines';
import { checkRoof, validateRoof } from '../roofValid';
import { outlineGenerators, outlineRuleBroken, rng } from './support/outlineRule';
import { runs } from './support/roofPlans';

type P = { x: number; y: number };
const P = (pts: number[][]): P[] => pts.map(([x, y]) => ({ x: x!, y: y! }));
const outline = (input: FitRoofInput) => outlineOf(input);
const verdict = (input: FitRoofInput) => { const fit = fitRoof(input); return 'problem' in fit ? fit.problem : validateRoof(input, fit.faces).map((f) => f.kind); };

describe('the outline on its wall lines (onWallLines)', () => {
  // The rule, on what onWallLines returns: every wall of a line of walls on it, every wall with length the way it was
  // drawn, every corner within MOVE_M of the drawn corners it stands for, no two walls crossing whose walls as drawn do not;
  // or no outline (the fit refuses it).
  // Each generator tries one way to break it: jogs, millimetre jogs, square corners whose lines meet near 2 cm away,
  // steep short walls, curves, bends, random walls and outlines a few centimetres across.
  it.each(Object.keys(outlineGenerators))('keeps the outline rule on %s', (name) => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
      const input = outlineGenerators[name]!(rng(seed));
      const out = outline(input);
      // Only a corner drawn as many points over more than MOVE_M gives no outline: of these, only the clusters draw one.
      if (name !== 'clusters') expect(out).not.toBeNull();
      expect(outlineRuleBroken(input.ring, out)).toEqual([]);
    }), runs(200));
  });

  // The fit chooses a roof by the check's verdict on the outline (`outlineOf`), and the editor's rows come from the same
  // check on the same outline: the verdict does not depend on where the outline's list starts (review round 7).
  it.each(['jogs', 'steep', 'wild'])('judges a roof the same from any start of the list on %s', (name) => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), fc.integer({ min: 1, max: 40 }), (seed, by) => {
      const input = outlineGenerators[name]!(rng(seed));
      const fit = fitRoof(input);
      if ('problem' in fit) return;
      const n = input.ring.length, r = by % n;
      const turn = <T>(a: T[]) => [...a.slice(r), ...a.slice(0, r)];
      const turned: FitRoofInput = { ...input, ring: turn(input.ring), edges: turn(input.edges), ...(input.edgePitch ? { edgePitch: turn(input.edgePitch) } : {}) };
      // The whole fault, its walls in the drawn numbers: a row names the wall, so the same kind on another wall differs.
      const own = (k?: number) => (k === undefined ? {} : { edge: (k + r) % n });
      const read = validateRoof(input, fit.faces);
      expect(validateRoof(turned, fit.faces.map((f) => ({ ...f, edge: (f.edge - r + n) % n }))).map((f) => ({ ...f, ...own(f.edge), ...(f.wall === undefined ? {} : { wall: (f.wall + r) % n }) }))).toEqual(read);
      // The fit chooses the roof by `checkRoof` on its own outline: the same faults, walls included.
      const o = outlineOf(input)!;
      const place = (k: number) => o.kept.indexOf(k);
      const onOutline = checkRoof({ ...input, ring: o.ring, edges: o.kept.map((k) => input.edges[k]!), ...(input.edgePitch ? { edgePitch: o.kept.map((k) => input.edgePitch![k]!) } : {}) }, fit.faces.map((f) => ({ ...f, edge: place(f.edge) })));
      expect(onOutline.map(({ kind, edge, wall }) => ({ kind, edge: edge === undefined ? undefined : o.kept[edge], wall: wall === undefined ? undefined : o.kept[wall] })))
        .toEqual(read.map(({ kind, edge, wall }) => ({ kind, edge, wall })));
    }), runs(40));
  });

  it('takes out a jog of 7 mm across a line, and the roof on the rest is sound (review round 5)', () => {
    const input: FitRoofInput = { ring: P([[-0.986, 2.321], [-0.992, 2.318], [-1.004, 2.373], [-2.3, 5.378], [-2.668, 6.243], [-4.353, -1.845], [-0.003, 0.008]]), edges: Array(7).fill('eaves'), pitch: 35 };
    const out = outline(input)!;
    expect(out.ring).toHaveLength(6);
    expect(outlineRuleBroken(input.ring, out)).toEqual([]);
    expect(verdict(input)).toEqual([]);
  });

  it('puts the walls of a plan with square corners off by up to 1.6 cm on their lines (review round 5)', () => {
    const input: FitRoofInput = {
      ring: P([[-0.003, 0.001], [-0.459, -2.351], [-0.445, -2.354], [-0.49, -2.588], [-0.493, -2.587], [-1.283, -6.665], [-1.3, -6.662], [-1.526, -7.828], [-1.515, -7.822], [0.549, -8.222],
        [0.546, -8.238], [6.27, -9.346], [6.264, -9.338], [7.781, -1.507], [7.788, -1.51], [4.502, -0.873], [4.5, -0.882], [-0.002, -0.01]]),
      edges: Array(18).fill('eaves'), pitch: 35,
    };
    expect(outlineRuleBroken(input.ring, outline(input))).toEqual([]);
    expect(verdict(input)).toEqual([]);
  });

  it('does not put a wall at 85 degrees to a line on it, though both its ends are within ON_LINE_M of the line', () => {
    // A 1.8 cm wall at 85 degrees between two pieces of a front: it runs across the line, not along it.
    const t = (85 * Math.PI) / 180;
    const ring = P([[0, 0], [4, 0], [4 + 0.018 * Math.cos(t), 0.018 * Math.sin(t)], [10, 0.018 * Math.sin(t)], [10, 6], [0, 6]]);
    const out = outline({ ring, edges: Array(6).fill('eaves'), pitch: 35 })!;
    const j = out.kept.indexOf(1);
    expect(j < 0 || out.lineOf.filter((l) => l === out.lineOf[j]).length === 1).toBe(true);
    expect(outlineRuleBroken(ring, out)).toEqual([]);
  });

  // Finding 2 stays as it is on main: squaring a short wall to the long walls beside it moved corners that the roof
  // part's readers match to the drawn walls (wing ends, rooms, open notices), so it waits for its own design. The study
  // of that design: scratchpad/s9/straight-followup.md (the roof-snap merge train's PR names it).
  it.todo('a front with a gable recess gives a sound roof at every bearing (finding 2)');

  it('the check reads faces fitted on another outline without throwing', () => {
    // A saved roof whose walls have moved since: the check gives faults, not a throw.
    const rnd = rng(11);
    let faces: RoofFitFace[] = [];
    for (const name of ['jogs', 'steep', 'square']) for (let i = 0; i < 30; i += 1) {
      const input = outlineGenerators[name]!(rnd);
      expect(() => validateRoof(input, faces)).not.toThrow();
      const fit = fitRoof(input);
      if (!('problem' in fit)) faces = fit.faces;
    }
  });

  it('refuses an outline a few centimetres across, with the fix, and does not throw', () => {
    // The cut leaves the main wing with no area: no ridge, no section. Main threw here.
    const input: FitRoofInput = { ring: P([[0, 0.005], [-0.028, -0.014], [0.016, -0.011]]), edges: ['eaves', 'eaves', 'half-hip'], pitch: 35 };
    expect(verdict(input)).toBe('This outline is too small for a roof. Draw its walls at their real size, or draw the roof planes.');
  });

  it('gives no outline for a corner drawn as 220 walls of 0.4 mm, and the fit refuses it (review round 6)', () => {
    // The 220 walls have no length (under MIN_WALL_M) and span 8.8 cm, more than MOVE_M: no point stands for that corner,
    // and no wall there is on a line of walls to leave it. 150 such walls span 6 cm: a corner on the lines stands for them.
    const chamfer = (k: number): FitRoofInput => {
      const step = 0.0004 / Math.SQRT2;
      const ring = [{ x: 0, y: 0 }, ...Array.from({ length: k + 1 }, (_, i) => ({ x: 10 - k * step + i * step, y: i * step })), { x: 10, y: 6 }, { x: 0, y: 6.3 }];
      return { ring, edges: ring.map(() => 'eaves' as const), pitch: 35 };
    };
    expect(outline(chamfer(220))).toBeNull();
    expect(verdict(chamfer(220))).toBe('Vulcan cannot put the walls of this outline on straight lines. Draw the roof planes.');
    expect(outlineRuleBroken(chamfer(150).ring, outline(chamfer(150)))).toEqual([]);
    expect(verdict(chamfer(150))).toEqual([]);
  });
});
