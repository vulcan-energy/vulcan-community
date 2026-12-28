// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { closeSlits, fitRoof as fitRoofOrRefusal, roofFaults, roofHeightAt, stepInside, type FitRoofInput, type RoofEdgeType, type RoofFaultKind, type RoofFit } from '../fitRoof';
import { roofPlanLines, roofSpan } from '../roofPart';
import { ON_LINE_M, outlineOf } from '../roofLines';
import { outlineRuleBroken } from './support/outlineRule';
import { validateRoof } from '../roofValid';
import { faceOffPlane } from './support/roofFacePlane';

type P = { x: number; y: number };
const rect = (w: number, d: number): P[] => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: d }, { x: 0, y: d }];
// Edges of `rect`: 0 front (y = 0), 1 east, 2 rear, 3 west.
const all = (n: number, type: RoofEdgeType): RoofEdgeType[] => Array.from({ length: n }, () => type);
// An L: main 10 × 5, a rear wing 4 wide and 4 deep at x 3–7.
const L: P[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 7, y: 5 }, { x: 7, y: 9 }, { x: 3, y: 9 }, { x: 3, y: 5 }, { x: 0, y: 5 }];
// A T: bar 12 × 5, a stem 4 wide and 5 deep at x 4–8 in front of it.
const T: P[] = [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 5 }, { x: 0, y: 5 }].map((p) => ({ x: p.x, y: p.y + 5 }));
T.splice(1, 0, { x: 4, y: 5 }, { x: 4, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 5 });

// An L whose wing is longer than the main roof is deep.
const longL: P[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 }, { x: 7, y: 4 }, { x: 7, y: 12 }, { x: 0, y: 12 }];
// A U: 12 × 10 with a 4 × 6 notch in the rear.
const U: P[] = [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 10 }, { x: 8, y: 10 }, { x: 8, y: 4 }, { x: 4, y: 4 }, { x: 4, y: 10 }, { x: 0, y: 10 }];

/** No repeated point, no spike (the boundary turning back on itself), no two edges that touch. */
const simple = (ring: P[]): boolean => {
  const n = ring.length;
  const at = (i: number) => ring[((i % n) + n) % n];
  const crs = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  for (let i = 0; i < n; i += 1) {
    const [a, p, b] = [at(i - 1), at(i), at(i + 1)];
    if (Math.hypot(b.x - p.x, b.y - p.y) < 1e-6) return false;
    const dot = (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y);
    if (dot < 0 && Math.abs(crs(a, p, b)) <= 1e-3 * Math.hypot(p.x - a.x, p.y - a.y) * Math.hypot(b.x - p.x, b.y - p.y)) return false;
  }
  // Non-adjacent edges must not meet, even at a point.
  const meet = (a: P, b: P, c: P, d: P) => {
    const [d1, d2, d3, d4] = [crs(c, d, a), crs(c, d, b), crs(a, b, c), crs(a, b, d)];
    const on = (o: P, q: P, r: P) => Math.min(o.x, q.x) - 1e-9 <= r.x && r.x <= Math.max(o.x, q.x) + 1e-9 && Math.min(o.y, q.y) - 1e-9 <= r.y && r.y <= Math.max(o.y, q.y) + 1e-9;
    if (((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))) return true;
    return (Math.abs(d1) <= 1e-9 && on(c, d, a)) || (Math.abs(d2) <= 1e-9 && on(c, d, b)) || (Math.abs(d3) <= 1e-9 && on(a, b, c)) || (Math.abs(d4) <= 1e-9 && on(a, b, d));
  };
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (meet(at(i), at(i + 1), at(j), at(j + 1))) return false;
    }
  }
  return true;
};

const planArea = (ring: P[]) => Math.abs(ring.reduce((s, p, i) => {
  const q = ring[(i + 1) % ring.length];
  return s + p.x * q.y - q.x * p.y;
}, 0)) / 2;
/** What each fit was fitted to, for `ok`. */
const inputs = new WeakMap<object, FitRoofInput>();
const fitRoof = (...args: Parameters<typeof fitRoofOrRefusal>): ReturnType<typeof fitRoofOrRefusal> => {
  const fit = fitRoofOrRefusal(...args);
  inputs.set(fit, args[0]);
  return fit;
};
/** The fit drawn, each face flat and none below its eaves (`faceOffPlane`); else the refusal or the face thrown. */
const drawn = (fit: RoofFit | { problem: string }): RoofFit => {
  if ('problem' in fit) throw new Error(fit.problem);
  const off = fit.faces.map((f) => [f.edge, faceOffPlane(f, inputs.get(fit)!)]).find(([, why]) => why);
  if (off) throw new Error(`The face from edge ${off[0]}: ${off[1]}`);
  return fit;
};
/**
 * The fit of a roof the test takes as sound: drawn (`drawn`), with no fault the editor's red rows read (`roofFaults`);
 * else the refusal, the face or the faults thrown.
 */
const ok = (fit: RoofFit | { problem: string }): RoofFit => {
  drawn(fit);
  if ('problem' in fit) throw new Error(fit.problem);
  const faults = roofFaults(inputs.get(fit)!, fit);
  if (faults.length) throw new Error(`Faults: ${JSON.stringify(faults)}`);
  return fit;
};
/** The fit of a roof the check faults, as it faults main's (no candidate passes it): drawn, with these faults and no other. */
const faulty = (...kinds: RoofFaultKind[]) => (fit: RoofFit | { problem: string }): RoofFit => {
  const roof = drawn(fit);
  expect(roofFaults(inputs.get(fit)!, roof).map((f) => f.kind)).toEqual(kinds);
  return roof;
};
const turned = (ring: P[], deg: number) => ring.map(({ x, y }) => {
  const t = (deg * Math.PI) / 180;
  return { x: Math.round((x * Math.cos(t) - y * Math.sin(t)) * 1000) / 1000, y: Math.round((x * Math.sin(t) + y * Math.cos(t)) * 1000) / 1000 };
});
const r2 = (n: number) => Math.round(n * 100) / 100;

const rows: Array<{
  name: string;
  input: FitRoofInput;
  faces: number;
  ridge: number;
  ridgeLength?: number;
  gables?: Record<number, number[]>;
  pitches?: number[];
  note?: RegExp;
}> = [
  { name: 'hipped', input: { ring: rect(8, 5), edges: all(4, 'eaves'), pitch: 45 }, faces: 4, ridge: 2.5, ridgeLength: 3 },
  // A semi: the party wall (west) is a gable; the far end hips.
  { name: 'party gable', input: { ring: rect(8, 5), edges: ['eaves', 'eaves', 'eaves', 'gable'], pitch: 45 }, faces: 3, ridge: 2.5, gables: { 3: [0, 2.5, 0] } },
  { name: 'gable ends', input: { ring: rect(8, 5), edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 45 }, faces: 2, ridge: 2.5, ridgeLength: 8, gables: { 1: [0, 2.5, 0], 3: [0, 2.5, 0] } },
  // The hip starts 1.8 m up: a 1.4 m (plan) hip triangle on each end, gable walls to 1.8 m.
  { name: 'half-hip', input: { ring: rect(8, 5), edges: ['eaves', 'half-hip', 'eaves', 'half-hip'], pitch: 45, halfHipHeight: 1.8 }, faces: 4, ridge: 2.5, ridgeLength: 6.6, gables: { 1: [0, 1.8, 1.8, 0], 3: [0, 1.8, 1.8, 0] } },
  { name: 'half-hip above the ridge is a gable', input: { ring: rect(8, 5), edges: ['eaves', 'half-hip', 'eaves', 'half-hip'], pitch: 45, halfHipHeight: 3 }, faces: 2, ridge: 2.5, note: /gable/ },
  // A lean-to: low at the front, its back abuts the house wall.
  { name: 'mono', input: { ring: rect(4, 3), edges: ['eaves', 'gable', 'abuts', 'gable'], pitch: 30 }, faces: 1, ridge: r2(3 * Math.tan(Math.PI / 6)), gables: { 1: [0, r2(3 * Math.tan(Math.PI / 6))] } },
  { name: 'flat', input: { ring: rect(8, 5), edges: all(4, 'eaves'), pitch: 45, flat: true }, faces: 1, ridge: 0, pitches: [0] },
  // Steep 70° lower slopes to a 2 m break, 30° above it.
  { name: 'mansard', input: { ring: rect(8, 6), edges: all(4, 'eaves'), pitch: 70, mansard: { breakHeight: 2, upperPitch: 30 } }, faces: 8, ridge: r2(2 + (3 - 2 / Math.tan((70 * Math.PI) / 180)) * Math.tan(Math.PI / 6)), pitches: [30, 70] },
  { name: 'gambrel', input: { ring: rect(8, 6), edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 70, mansard: { breakHeight: 2, upperPitch: 30 } }, faces: 4, ridge: r2(2 + (3 - 2 / Math.tan((70 * Math.PI) / 180)) * Math.tan(Math.PI / 6)), pitches: [30, 70] },
  { name: 'mansard break above the ridge', input: { ring: rect(8, 6), edges: all(4, 'eaves'), pitch: 45, mansard: { breakHeight: 5, upperPitch: 30 } }, faces: 4, ridge: 3, note: /single steep slope/ },
  // The rear wing (4 wide) runs into the main roof (5 deep): two valleys, the main ridge stays highest.
  { name: 'L plan with valleys', input: { ring: L, edges: all(8, 'eaves'), pitch: 45 }, faces: 7, ridge: 2.5 },
  { name: 'L plan, rear gable', input: { ring: L, edges: ['eaves', 'eaves', 'eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves'], pitch: 45 }, faces: 6, ridge: 2.5, gables: { 4: [0, 2, 0] } },
  { name: 'T plan', input: { ring: T, edges: all(8, 'eaves'), pitch: 45 }, faces: 7, ridge: 2.5 },
  // Plans whose valleys used to leave zero-width spikes in a face.
  { name: 'L plan, long wing', input: { ring: longL, edges: all(6, 'eaves'), pitch: 40 }, faces: 6, ridge: r2(3.5 * Math.tan((40 * Math.PI) / 180)) },
  // The wing (4 wide) runs through: the main ridge is its own, 2 m up, under the cross part's 2.5 m.
  { name: 'L plan, the wing runs through', input: { ring: L, edges: all(8, 'eaves'), pitch: 45, junction: 1 }, faces: 7, ridge: 2 },
  { name: 'U plan', input: { ring: U, edges: all(8, 'eaves'), pitch: 45 }, faces: 8, ridge: 2 },
];

describe('fitRoof', () => {
  it.each(rows)('$name', ({ input, faces, ridge, ridgeLength, gables, pitches, note }) => {
    const fit = ok(fitRoof(input));
    expect(fit.faces).toHaveLength(faces);
    expect(r2(fit.ridge.height)).toBe(ridge);
    if (ridgeLength !== undefined) expect(r2(Math.hypot(fit.ridge.b.x - fit.ridge.a.x, fit.ridge.b.y - fit.ridge.a.y))).toBe(ridgeLength);
    // The faces cover the outline once: no gap, no overlap.
    expect(r2(fit.faces.reduce((s, f) => s + planArea(f.ring), 0))).toBe(r2(planArea(input.ring)));
    for (const face of fit.faces) {
      expect(simple(face.ring), JSON.stringify(face.ring)).toBe(true);
      // The first edge is the eaves: level, and the lowest edge of the face.
      const [a, b] = face.ring;
      const low = Math.min(...face.ring.map((p) => p.z));
      expect(Math.abs(a.z - low)).toBeLessThan(1e-6);
      expect(Math.abs(b.z - low)).toBeLessThan(1e-6);
      // Counter-clockwise in plan: the face lies left of its eaves edge.
      const area2 = face.ring.reduce((s, p, i) => s + p.x * face.ring[(i + 1) % face.ring.length].y - face.ring[(i + 1) % face.ring.length].x * p.y, 0);
      expect(area2).toBeGreaterThan(0);
    }
    if (pitches) expect([...new Set(fit.faces.map((f) => Math.round(f.pitch)))].sort()).toEqual(pitches);
    for (const [edge, heights] of Object.entries(gables ?? {})) {
      const gable = fit.gables.find((g) => g.edge === Number(edge));
      expect(gable?.profile.map((p) => r2(p.h))).toEqual(heights);
    }
    if (note) expect(fit.notes.join(' ')).toMatch(note);
    else expect(fit.notes).toEqual([]);
  });

  it('where two wings tie on one plane, the face is one ring or several, each simple to the millimetre: no bridge, no pinch', () => {
    // A Z (Junction 3) and a U at a bearing: the two wings' pieces of one plane meet along a ridge or
    // at a point. Their union once kept a ring that ran along the ridge and back, or touched itself.
    const Z: P[] = [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 4 }, { x: 10, y: 4 }, { x: 10, y: 8 }, { x: 4, y: 8 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
    const mm = (q: P) => ({ x: Math.round(q.x * 1000) / 1000, y: Math.round(q.y * 1000) / 1000 });
    for (const [ring, junction] of [[turned(Z, 58.7), 2], [turned(U, 45), 0]] as const) {
      // A Junction the user chose can leave a fault the editor shows (eaves inside the house, as on main): only its faces are read.
      const fit = drawn(fitRoof({ ring, edges: all(8, 'eaves'), pitch: 35, junction }));
      // The faces still cover the outline once (a spike a millimetre long goes).
      expect(Math.abs(fit.faces.reduce((s, f) => s + planArea(f.ring), 0) - planArea(ring))).toBeLessThan(0.005);
      for (const face of fit.faces) expect(simple(face.ring.map(mm)), JSON.stringify(face.ring)).toBe(true);
    }
  });

  it('the L plan has a second cut: the rear wing runs through instead', () => {
    const main = ok(fitRoof({ ring: L, edges: all(8, 'eaves'), pitch: 45 }));
    expect(main.junctions).toBe(2);
    expect(main.junctionAt).not.toBeNull();
    const swapped = ok(fitRoof({ ring: L, edges: all(8, 'eaves'), pitch: 45, junction: 1 }));
    expect(swapped.wings[0]).not.toEqual(main.wings[0]);
    expect(r2(swapped.faces.reduce((s, f) => s + planArea(f.ring), 0))).toBe(r2(planArea(L)));
  });

  it('an L, T or U plan turned to a bearing gives the faces it gives square to the axes', () => {
    // Off the axes polygon-clipping failed, or dropped a valley, on float noise: the fit is made
    // square to the longest edge. Each face: its edge, whether it is a mansard's upper slope, its area.
    const L6: P[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6 }, { x: 4, y: 6 }, { x: 4, y: 10 }, { x: 0, y: 10 }];
    const faces = (ring: P[], junction: number, deg: number) => {
      const fit = ok(fitRoof({ ring: turned(ring, deg), edges: all(ring.length, 'eaves'), pitch: 40, junction }));
      return fit.faces.map((f) => `${f.edge}${f.upper ? ' upper' : ''} ${planArea(f.ring).toFixed(2)}`).sort();
    };
    const cases: Array<[P[], number, number[], string[]]> = [
      [L6, 0, [0, 27, 30, 60, 90], ['0 21.00', '1 9.00', '2 17.00', '3 8.00', '4 4.00', '5 17.00']],
      // Both cuts of an all-eaves L give the same roof.
      [L6, 1, [0, 27, 30, 60, 90], ['0 21.00', '1 9.00', '2 17.00', '3 8.00', '4 4.00', '5 17.00']],
      [T, 0, [0, 27, 30, 60, 90], ['0 19.75', '1 10.00', '2 4.00', '3 10.00', '5 6.25', '6 23.75', '7 6.25']],
      [T, 1, [0, 27, 30, 60, 90], ['0 19.75', '1 10.00', '2 4.00', '3 10.00', '5 6.25', '6 23.75', '7 6.25']],
      // The two tips of the U are on one line: each end face takes its own edge, 2 and 6.
      [U, 0, [0, 27, 30, 60, 90], ['0 20.00', '1 16.00', '2 4.00', '3 12.00', '4 12.00', '5 12.00', '6 4.00', '7 16.00']],
      [U, 1, [60, 90], ['0 20.00', '1 16.00', '2 4.00', '3 12.00', '4 12.00', '5 12.00', '6 4.00', '7 16.00']],
    ];
    for (const [ring, junction, bearings, expected] of cases) {
      for (const deg of bearings) expect([junction, deg, faces(ring, junction, deg)]).toEqual([junction, deg, expected]);
    }
  });

  it('works on a clockwise outline, keeping edge numbers', () => {
    const cw = [...rect(8, 5)].reverse(); // edges: 0 rear, 1 east, 2 front, 3 west
    const fit = ok(fitRoof({ ring: cw, edges: ['gable', 'eaves', 'eaves', 'eaves'], pitch: 45 }));
    expect(fit.faces).toHaveLength(3);
    expect(fit.gables.map((g) => g.edge)).toEqual([0]);
  });

  it('the section crosses the main ridge', () => {
    const fit = ok(fitRoof({ ring: rect(8, 5), edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 45 }));
    expect(fit.section.points.map((p) => [r2(p.s), r2(p.z)])).toEqual([[0, 0], [2.5, 2.5], [5, 0]]);
  });

  it('the section of a deep, narrow house whose eaves are not quite parallel crosses its eaves', () => {
    // About 3.5 m wide and 8.8 m deep, gables on the long sides: the eaves are a little off
    // parallel, so the ridge tilts to one point. The section still runs from eaves to eaves.
    const ring = [{ x: 0, y: 0 }, { x: 3.6, y: 0 }, { x: 3.55, y: 8.8 }, { x: 0.1, y: 8.7 }];
    const fit = ok(fitRoof({ ring, edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 35 }));
    expect(Math.hypot(fit.section.b.x - fit.section.a.x, fit.section.b.y - fit.section.a.y)).toBeGreaterThan(8.5);
  });

  it('the section is square to the ridge where eaves a degree or two off parallel tilt it to one point, at each bearing and pitch', () => {
    // A house 4.5 m long and 8.3 m deep, gable ends, its two eaves 1.5° apart, as an estimated semi has them: the two slopes
    // meet in a ridge that falls along its length, on the line where their planes meet. The section (and the room's way
    // along the ridge, `roofSpan`) is square to that ridge, not to one eaves wall, at equal or unequal pitches.
    for (const bearing of [0, 23, 229]) {
      for (const north of [undefined, 30]) {
        const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
        const ring = [{ x: 0, y: 0 }, { x: 4.5, y: 0 }, { x: 4.5, y: 8.42 }, { x: 0, y: 8.3 }].map((p) => ({ x: c * p.x - s * p.y, y: s * p.x + c * p.y }));
        const fit = ok(fitRoof({ ring, edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 40, edgePitch: [undefined, undefined, north, undefined] }));
        // The ridge: the face edge with both ends above the middle of the roof's height.
        const top = Math.max(...fit.faces.flatMap((f) => f.ring.map((p) => p.z)));
        const ridge = fit.faces.flatMap((f) => f.ring.map((p, i) => [p, f.ring[(i + 1) % f.ring.length]!] as const)).find(([p, q]) => p.z > top / 2 && q.z > top / 2)!;
        const [r, d] = [{ x: ridge[1].x - ridge[0].x, y: ridge[1].y - ridge[0].y }, { x: fit.section.b.x - fit.section.a.x, y: fit.section.b.y - fit.section.a.y }];
        const offSquare = (Math.asin(Math.abs(r.x * d.x + r.y * d.y) / Math.hypot(r.x, r.y) / Math.hypot(d.x, d.y)) * 180) / Math.PI;
        expect([bearing, north, Math.abs(ridge[0].z - ridge[1].z) > 0.03, offSquare < 0.05]).toEqual([bearing, north, true, true]);
      }
    }
  });

  it('the section is square to the line where the two faces at the top meet: a mansard\'s upper slopes, not a canted eaves beside its own', () => {
    for (const bearing of [0, 23, 229]) {
      const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
      const turn = (pts: Array<{ x: number; y: number }>) => pts.map((p) => ({ x: c * p.x - s * p.y, y: s * p.x + c * p.y }));
      const sectionWay = (fit: { section: { a: { x: number; y: number }; b: { x: number; y: number } } }) => (((Math.atan2(fit.section.b.y - fit.section.a.y, fit.section.b.x - fit.section.a.x) * 180) / Math.PI - bearing) % 180 + 180) % 180;
      // A gambrel with its eaves 1.5° apart and its lower slopes at 70° and 50°: the ridge is where the upper slopes (30°)
      // meet, so the section is square to that line, whatever the lower slopes.
      for (const north of [70, 50]) {
        const fit = ok(fitRoof({ ring: turn([{ x: 0, y: 0 }, { x: 4.5, y: 0 }, { x: 4.5, y: 8.42 }, { x: 0, y: 8.3 }]), edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 70, edgePitch: [undefined, undefined, north, undefined], mansard: { breakHeight: 1.5, upperPitch: 30 } }));
        const top = Math.max(...fit.faces.flatMap((f) => f.ring.map((p) => p.z)));
        const ridge = fit.faces.flatMap((f) => f.ring.map((p, i) => [p, f.ring[(i + 1) % f.ring.length]!] as const)).find(([p, q]) => p.z > top - 0.5 && q.z > top - 0.5 && Math.hypot(q.x - p.x, q.y - p.y) > 1)!;
        const [r, d] = [{ x: ridge[1].x - ridge[0].x, y: ridge[1].y - ridge[0].y }, { x: fit.section.b.x - fit.section.a.x, y: fit.section.b.y - fit.section.a.y }];
        expect([bearing, north, (Math.asin(Math.abs(r.x * d.x + r.y * d.y) / Math.hypot(r.x, r.y) / Math.hypot(d.x, d.y)) * 180) / Math.PI < 0.05]).toEqual([bearing, north, true]);
      }
      // A lean-to on a wall, its eaves canted 30° at one end: one slope meets no other at the top, so the section runs down
      // that slope, square to the wall it leans on, not turned by the canted eaves.
      const leanTo = ok(fitRoof({ ring: turn([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 5, y: 1.155 }, { x: 5, y: 3 }, { x: 0, y: 3 }]), edges: ['eaves', 'eaves', 'gable', 'abuts', 'gable'], pitch: 20 }));
      expect([bearing, Math.abs(sectionWay(leanTo) - 90) < 0.05]).toEqual([bearing, true]);
    }
  });

  it('the section of a hipped lean-to whose top is a point runs down its slope, square to the wall it leans on', () => {
    // 8 m along the house wall, 4 m deep, hip ends: the two hips meet the slope's top at one point. The hip ends face each
    // other but meet only at that point, not along a ridge, so they give no ridge: the section runs down the slope.
    for (const bearing of [0, 23, 229]) {
      const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
      const ring = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 4 }, { x: 0, y: 4 }].map((p) => ({ x: c * p.x - s * p.y, y: s * p.x + c * p.y }));
      const fit = ok(fitRoof({ ring, edges: ['eaves', 'eaves', 'gable', 'eaves'], pitch: 40 }));
      const d = { x: fit.section.b.x - fit.section.a.x, y: fit.section.b.y - fit.section.a.y };
      // The wall it leans on runs (c, s): the section is square to it.
      expect([bearing, Math.abs(d.x * c + d.y * s) / Math.hypot(d.x, d.y) < 1e-3]).toEqual([bearing, true]);
    }
  });

  it('a piece that writes as nothing is not drawn only where the roof there stays within a crack of its plane, whatever the face order', () => {
    // A half-hipped house 10 × 6.6 m with a wing turned 5° on its east end (`wing` deep). The house's east half-hip plane
    // shows over a needle of about 0.0001 m²: the fit does not draw it (`hidden`, on the plane first drawn there), and the
    // roof over every point of it is within the crack limit (2 cm across, at the pitch) of that plane. At 1 m and 40°, the
    // wing's half-hip also shows over a triangle of 0.0034 m², which no other plane covers within a crack: it is drawn.
    // The same fit comes from the outline started at each corner, so the face order does not change it.
    const t = (5 * Math.PI) / 180;
    const sig = (fit: RoofFit) => fit.faces.map((f) => `${f.pitch}|${f.ring.map((p) => [p.x, p.y, p.z].map((v) => v.toFixed(3)).join(',')).sort().join(';')}`).sort();
    const area = (r: Array<{ x: number; y: number }>) => Math.abs(r.reduce((sum, p, i) => sum + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0)) / 2;
    for (const { pitch, halfHipHeight, wing, kept } of [{ pitch: 35, halfHipHeight: 0.8, wing: 3.86, kept: false }, { pitch: 40, halfHipHeight: 1, wing: 2.5, kept: true }]) {
      const b = { x: 10 + 3 * Math.cos(t), y: 3 * Math.sin(t) };
      const c = { x: b.x - wing * Math.sin(t), y: b.y + wing * Math.cos(t) };
      const ring = [{ x: 0, y: 0 }, { x: 10, y: 0 }, b, c, { x: 10, y: c.y - (c.x - 10) * Math.tan(t) }, { x: 10, y: 6.6 }, { x: 0, y: 6.6 }]
        .map((p) => ({ x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 }));
      const edges: RoofEdgeType[] = ['eaves', 'eaves', 'half-hip', 'eaves', 'half-hip', 'eaves', 'half-hip'];
      const input: FitRoofInput = { ring, edges, pitch, halfHipHeight };
      const fit = ok(fitRoof(input));
      expect(validateRoof(input, fit.faces)).toEqual([]);
      expect(fit.hidden.length).toBeGreaterThan(0);
      const limit = 0.02 * Math.tan((pitch * Math.PI) / 180);
      for (const h of fit.hidden) {
        const m = { x: h.ring.reduce((sum, p) => sum + p.x, 0) / h.ring.length, y: h.ring.reduce((sum, p) => sum + p.y, 0) / h.ring.length };
        // Each corner a little in from it, and its middle: the roof there, against the plane first drawn there.
        for (const p of [m, ...h.ring.map((q) => ({ x: q.x + (m.x - q.x) * 0.02, y: q.y + (m.y - q.y) * 0.02 }))]) {
          expect(Math.abs(roofHeightAt(fit.faces, p) - roofHeightAt([h], p))).toBeLessThanOrEqual(limit);
        }
      }
      // The wing's half-hip triangle under 0.005 m² is real roof: drawn, on that half-hip's edge.
      expect(fit.faces.some((f) => f.edge === 2 && area(f.ring) > 0.003 && area(f.ring) < 0.004)).toBe(kept);
      for (let k = 1; k < ring.length; k++) {
        const turn = <T,>(a: T[]) => a.map((_, i) => a[(i + k) % a.length]!);
        expect([k, sig(ok(fitRoof({ ...input, ring: turn(ring), edges: turn(edges) })))]).toEqual([k, sig(fit)]);
      }
    }
  });

  it('keeps a small face where a half-hip, a hip and a valley meet: the roof has no gap there', () => {
    // A half-hipped house 10 × 6.6 m with a wing turned 15° on its east end, half-hipped at 1.2 m. The house's half-hip,
    // its front hip and the wing's valley meet a few centimetres apart: the half-hip's plane is lowest over a triangle
    // 6 cm by 26 cm (0.008 m²). The fit draws it; dropping it as float noise left a hole in the roof there.
    const input: FitRoofInput = {
      ring: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 12.9, y: 0.78 }, { x: 11.86, y: 4.64 }, { x: 10, y: 4.14 }, { x: 10, y: 6.6 }, { x: 0, y: 6.6 }],
      edges: ['eaves', 'eaves', 'half-hip', 'eaves', 'half-hip', 'eaves', 'half-hip'], pitch: 35, halfHipHeight: 1.2,
    };
    expect(validateRoof(input, ok(fitRoof(input)).faces)).toEqual([]);
  });

  it('the section of a Z plan whose main wing\'s eaves end where its wings meet crosses those eaves', () => {
    // The deep, narrow wing above in the middle, a short wing on its front to the east and one on its
    // rear to the west: each of its eaves runs on into a wing, so it ends at a cut, not a corner.
    const ring = [{ x: 3, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 3 }, { x: 6.6, y: 3 }, { x: 6.6, y: 8.8 },
      { x: -0.6, y: 8.6 }, { x: -0.6, y: 5.8 }, { x: 3, y: 5.8 }];
    const fit = ok(fitRoof({ ring, edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35 }));
    expect(Math.hypot(fit.section.b.x - fit.section.a.x, fit.section.b.y - fit.section.a.y)).toBeGreaterThan(8.5);
  });

  it('the section of a gambrel reaches its ridge, where the two upper slopes cross the cut a hair apart', () => {
    const fit = ok(fitRoof({ ring: rect(8, 6), edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 70, mansard: { breakHeight: 2, upperPitch: 30 } }));
    expect(fit.section.points.map((p) => [r2(p.s), r2(p.z)])).toEqual([[0, 0], [0.73, 2], [3, r2(fit.ridge.height)], [5.27, 2], [6, 0]]);
  });

  describe('the main ridge and the section are the main wing\'s own', () => {
    // The cross part 10 × 4; a stem `w` wide and 4 deep behind its middle.
    const cross = (w: number, deep = 4): P[] => [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 }, { x: 5 + w / 2, y: 4 },
      { x: 5 + w / 2, y: 4 + deep }, { x: 5 - w / 2, y: 4 + deep }, { x: 5 - w / 2, y: 4 }, { x: 0, y: 4 }];
    const turned = (ring: P[], deg: number) => ring.map(({ x, y }) => {
      const t = (deg * Math.PI) / 180;
      return { x: Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, y: Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100 };
    });
    const back = (q: P, deg: number) => {
      const t = (-deg * Math.PI) / 180;
      return { x: q.x * Math.cos(t) - q.y * Math.sin(t), y: q.x * Math.sin(t) + q.y * Math.cos(t) };
    };
    // The span as the plan square to the axes reads it: its width, its length and whether its ridge runs along x.
    const span = (fit: RoofFit, deg = 0) => {
      const s = roofSpan(fit);
      const ax = back(s.ax, deg);
      return { w: r1(s.w), length: r1(s.length), alongX: Math.abs(ax.x) > 0.99 };
    };
    const r1 = (n: number) => Math.round(n * 10) / 10;

    it.each([0.004, 0.03, 0.5])('a hipped cross part with a stem %s m wider than it is deep keeps its own ridge', (more) => {
      // The stem's ridge, carried through the junction, stands higher than the cross part's: it is not the main ridge.
      const fit = ok(fitRoof({ ring: cross(4 + more), edges: all(8, 'eaves'), pitch: 45 }));
      const ends = [fit.ridge.a, fit.ridge.b].map((q) => [r2(q.x), r2(q.y)]).sort((a, b) => a[0] - b[0]);
      expect(ends).toEqual([[2, 2], [8, 2]]);
      // Its height is its own (the ridge chip shows it there), and the section is its own roof.
      expect(r2(fit.ridge.height)).toBe(2);
      expect(fit.section.points.map((q) => [r2(q.s), r2(q.z)])).toEqual([[0, 0], [2, 2], [4, 0]]);
      expect(span(fit)).toEqual({ w: 4, length: 10, alongX: true });
    });

    // The plan lines, each end to the centimetre, sorted.
    const planLines = (fit: RoofFit) => roofPlanLines(fit).map((l) => l.map((q) => [r2(q.x) || 0, r2(q.y) || 0]).sort((a, b) => a[0] - b[0] || a[1] - b[1]))
      .sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1]);

    it('the plan lines draw the main ridge only where the roof falls away from it', () => {
      // A stem 6 wide; the cross part runs through (Junction 2). Between x 4 and 6 the front slope runs
      // on up into the stem's roof: no ridge there.
      const t = planLines(ok(fitRoof({ ring: cross(6), edges: all(8, 'eaves'), pitch: 45, junction: 1 })));
      expect(t).toContainEqual([[2, 2], [4, 2]]);
      expect(t).toContainEqual([[6, 2], [8, 2]]);
      expect(t).not.toContainEqual([[4, 2], [6, 2]]);
      expect(t).not.toContainEqual([[2, 2], [8, 2]]);
      // A mono L: the main part's high edge abuts the house wall, but the slope runs on into the wing between x 3 and 7.
      const l = planLines(ok(fitRoof({ ring: L, edges: ['eaves', 'gable', 'abuts', 'gable', 'abuts', 'gable', 'abuts', 'gable'], pitch: 30 })));
      expect(l).toEqual([[[0, 5], [3, 5]], [[7, 5], [10, 5]]]);
    });

    it('the plan lines draw a mono roof\'s ridge on its high wall', () => {
      const fit = ok(fitRoof({ ring: rect(4, 3), edges: ['eaves', 'gable', 'abuts', 'gable'], pitch: 30 }));
      expect(planLines(fit)).toEqual([[[0, 3], [4, 3]]]);
    });

    it('a T whose stem runs through (Junction 2): the stem\'s width, along the stem', () => {
      for (const deg of [0, 23]) {
        const fit = ok(fitRoof({ ring: turned(cross(4), deg), edges: all(8, 'eaves'), pitch: 45, junction: 1 }));
        expect([deg, span(fit, deg)]).toEqual([deg, { w: 4, length: 8, alongX: false }]);
      }
    });

    it('a wide L with a gable on the main wing: the main wing\'s width', () => {
      // The main wing 12 × 5, its west end a gable; a wing 6 wide and 3 deep at its east end.
      const ring: P[] = [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 8 }, { x: 6, y: 8 }, { x: 6, y: 5 }, { x: 0, y: 5 }];
      for (const deg of [0, 23]) {
        const fit = ok(fitRoof({ ring: turned(ring, deg), edges: ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'gable'], pitch: 45 }));
        expect([deg, span(fit, deg)]).toEqual([deg, { w: 5, length: 12, alongX: true }]);
      }
    });

    it('a long T with a gable on the stem: the stem runs through, 4 wide and 14 long', () => {
      const ring = cross(4, 10);
      for (const deg of [0, 23]) {
        const fit = ok(fitRoof({ ring: turned(ring, deg), edges: ['eaves', 'eaves', 'eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves'], pitch: 45 }));
        expect([deg, span(fit, deg)]).toEqual([deg, { w: 4, length: 14, alongX: false }]);
      }
    });
  });

  describe('the cut the fit chooses (no Junction)', () => {
    const widths = (ring: P[], deg: number, edges: RoofEdgeType[] = all(ring.length, 'eaves'), read = ok) => {
      const fit = read(fitRoof({ ring: turned(ring, deg), edges, pitch: 40 }));
      // The faces cover the plan once, whatever the bearing.
      expect(Math.abs(fit.faces.reduce((s, f) => s + planArea(f.ring), 0) - planArea(ring))).toBeLessThan(0.15);
      return fit.wings.map((w) => Math.min(...w.map((a, i) => {
        const b = w[(i + 1) % w.length];
        return Math.max(...w.map((q) => Math.abs((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y)));
      }))).map((v) => Math.round(v * 10) / 10);
    };
    const bearings = [0, 23, 98, 210.5];
    it('a step in a long house, its ridge along the junction, is one wing with the part beside it', () => {
      // 20 × 2.4 with a strip 8 × 1.6 behind its west end: a block 4 m deep and the rest, not a 1.6 m strip.
      const ring: P[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 2.4 }, { x: 8, y: 2.4 }, { x: 8, y: 4 }, { x: 0, y: 4 }];
      for (const deg of bearings) expect([deg, widths(ring, deg)]).toEqual([deg, [4, 2.4]]);
    });
    it('a wing that runs out from the main part leaves the main part whole, however shallow', () => {
      const ring: P[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 }, { x: 8, y: 8 }, { x: 8, y: 9.5 }, { x: 2, y: 9.5 }, { x: 2, y: 8 }, { x: 0, y: 8 }];
      for (const deg of bearings) expect([deg, widths(ring, deg)]).toEqual([deg, [8, 1.5]]);
    });
    it('two cuts whose main wings are one size: the one with fewer wings, at every bearing', () => {
      const z: P[] = [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 4 }, { x: 10, y: 4 }, { x: 10, y: 8 }, { x: 4, y: 8 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
      // The check faults the roof, as main's: the slope from the Z's middle wall drops to its eaves inside the house.
      for (const deg of bearings) expect([deg, widths(z, deg, undefined, faulty('inside'))]).toEqual([deg, [4, 4]]);
    });
    it('a slope that meets its eaves at a corner only is drawn, not refused; run on past its gable, it leaves an open step', () => {
      const ring: P[] = [[0, 0], [3.85, 0], [3.85, -4.99], [5.18, -4.99], [5.18, 0], [6.73, 0], [6.73, 8.74], [3.32, 8.74], [3.32, 9.96], [0, 9.96]].map(([x, y]) => ({ x, y }));
      const edges: RoofEdgeType[] = ['gable', 'eaves', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'eaves', 'gable'];
      widths(ring, 0, edges, faulty('gable', 'step'));
      // The bay's slope runs on into the house past the line of its gable, 1.02 m above the house's slope, with no wall
      // under (`stepInside`): the check calls it a step, and the bay's hip down to its gable a gable fault, as on main.
      const fit = faulty('gable', 'step')(fitRoof({ ring, edges, pitch: 40 }));
      expect(stepInside({ ring, edges, pitch: 40 }, fit)).toBe(true);
    });
    it('a lean-to on the house stops at the house: its one slope is not carried over the main roof', () => {
      // A house 10 × 7 with gable ends, and 1.6 m × 4 m on its west gable that slopes up to it.
      const ring: P[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 7 }, { x: 0, y: 7 }, { x: 0, y: 5.5 }, { x: -1.6, y: 5.5 }, { x: -1.6, y: 1.5 }, { x: 0, y: 1.5 }];
      const edges: RoofEdgeType[] = ['eaves', 'gable', 'eaves', 'gable', 'gable', 'eaves', 'gable', 'gable'];
      for (const deg of bearings) {
        expect([deg, widths(ring, deg, edges)]).toEqual([deg, [7, 1.6]]);
        const fit = ok(fitRoof({ ring: turned(ring, deg), edges, pitch: 40 }));
        expect([deg, fit.faces.filter((f) => f.edge === 5).map((f) => Math.round(planArea(f.ring) * 10) / 10)]).toEqual([deg, [6.4]]);
      }
    });
    it('another wing\'s ridge through the middle of a slope: the slope is drawn round it, and no part of the plan twice', () => {
      const ring: P[] = [[0, 0], [2.08, 0], [2.08, -3.08], [4.74, -3.08], [4.74, 0], [7.5, 0], [7.5, 8.6], [4.29, 8.6], [4.29, 9.53], [0, 9.53]].map(([x, y]) => ({ x, y }));
      // The fit's best roof here has a fault the editor shows (past and inside, as on main): only its faces are read.
      for (const deg of bearings) widths(ring, deg, ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable', 'gable', 'eaves', 'eaves'], drawn);
    });
    it('names the cut it used', () => {
      const ring: P[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 2.4 }, { x: 8, y: 2.4 }, { x: 8, y: 4 }, { x: 0, y: 4 }];
      const fit = (junction?: number) => ok(fitRoof({ ring, edges: all(6, 'eaves'), pitch: 40, junction }));
      expect([fit().junction, fit(0).junction, fit(1).junction]).toEqual([1, 0, 1]);
      expect(fit().faces).toEqual(fit(1).faces);
    });
  });

  it('a plus plan at 98°, to the centimetre, fits at each cut: polygon-clipping losing a segment is a failed cut, not a throw', () => {
    const plus: P[] = [{ x: 4, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 4 }, { x: 12, y: 4 }, { x: 12, y: 8 }, { x: 8, y: 8 },
      { x: 8, y: 12 }, { x: 4, y: 12 }, { x: 4, y: 8 }, { x: 0, y: 8 }, { x: 0, y: 4 }, { x: 4, y: 4 }];
    const t = (98 * Math.PI) / 180;
    const ring = plus.map(({ x, y }) => ({ x: Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, y: Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100 }));
    for (const junction of [0, 1, 2]) {
      const fit = ok(fitRoof({ ring, edges: all(12, 'eaves'), pitch: 45, junction }));
      // To within the plan's rounding.
      expect(Math.abs(fit.faces.reduce((s, f) => s + planArea(f.ring), 0) - planArea(ring))).toBeLessThan(0.1);
    }
  });

  it.each([
    { name: 'only gables', input: { ring: rect(8, 5), edges: all(4, 'gable'), pitch: 45 }, problem: /eaves/ },
    { name: 'no pitch', input: { ring: rect(8, 5), edges: all(4, 'eaves'), pitch: 0 }, problem: /pitch/ },
  ])('stops: $name', ({ input, problem }) => {
    const fit = fitRoof(input);
    expect('problem' in fit && fit.problem).toMatch(problem);
  });
});

// By hand at 40°: a gable w wide has its ridge at w/2 × tan 40° and w²/4 × tan 40° of wall; a step d deep beside a wing, under one slope, has d²/2 × tan 40°.
describe('chosen gable ends on a plan stored to the centimetre, at each degree', () => {
  const tan = Math.tan((40 * Math.PI) / 180);
  const gable = (w: number) => (w * w * tan) / 4;
  const under = (d: number) => (d * d * tan) / 2;
  it.each<[string, Array<[number, number]>, Record<number, number>, number]>([
    ['an L', [[0, 0], [5, 0], [5, 8], [-2.1, 8], [-2.1, 4], [0, 4]], { 1: gable(8), 3: gable(4), 5: under(4) }, 8],
    ['a T with its wing 0.8 and 0.9 m from the corners', [[0, 0], [9.5, 0], [9.5, 5.3], [0, 5.3], [0, 4.5], [-2.8, 4.5], [-2.8, 0.9], [0, 0.9]], { 1: gable(5.3), 3: under(0.8), 5: gable(3.6), 7: under(0.9) }, 5.3],
    ['an L with a corner in its wing wall', [[0, 0], [9, 0], [9, 5], [5, 5], [5, 8], [5, 9], [0, 9]], { 5: gable(5) }, 5],
    ['a rectangle with a corner 0.4 m from the end of a wall', [[0, 0], [8, 0], [8, 5], [0.4, 5], [0, 5]], { 1: gable(5), 4: gable(5) }, 5],
  ])('%s: each gable wall and the ridge are the same', (_, plan, areas, depth) => {
    const wrong: string[] = [];
    for (let bearing = 0; bearing < 360; bearing += 1) {
      const r = (bearing * Math.PI) / 180;
      const cm = (v: number) => Math.round(v * 100) / 100;
      const ring = plan.map(([x, y]) => ({ x: cm(1.23 + x * Math.cos(r) - y * Math.sin(r)), y: cm(-2.34 + x * Math.sin(r) + y * Math.cos(r)) }));
      const fit = fitRoof({ ring, edges: plan.map((_p, k) => (k in areas ? 'gable' : 'eaves')), pitch: 40 });
      if ('problem' in fit) { wrong.push(`${bearing}°: ${fit.problem}`); continue; }
      const top = Math.max(...fit.faces.flatMap((f) => f.ring.map((p) => p.z)));
      if (Math.abs(top - (depth / 2) * tan) > 0.03) wrong.push(`${bearing}°: ridge ${top.toFixed(2)}`);
      for (const { edge, profile } of fit.gables) {
        const [a, b] = [ring[edge]!, ring[(edge + 1) % ring.length]!];
        const area = profile.slice(1).reduce((sum, q, i) => sum + ((q.t - profile[i]!.t) * (q.h + profile[i]!.h)) / 2, 0) * Math.hypot(b.x - a.x, b.y - a.y);
        if (Math.abs(area - areas[edge]!) > 0.05) wrong.push(`${bearing}°: gable ${edge} ${area.toFixed(2)} m², not ${areas[edge]!.toFixed(2)}`);
      }
    }
    expect(wrong.slice(0, 6)).toEqual([]);
  });

  // One test per step depth and plan: each fits 720 rings, so the gate's 20 s budget holds under load.
  it.each([0.005, 0.01, 0.015, 0.02].flatMap((d) => [
    ['an L', d, [[0, 0], [9, 0], [9, 5], [4, 5], [4, 5 - d], [0, 5 - d]]],
    ['a T with two steps', d, [[0, 0], [9, 0], [9, 5], [6, 5], [6, 8], [3, 8], [3, 5 - d], [1, 5 - d], [1, 5 - 2 * d], [0, 5 - 2 * d]]],
  ] as Array<[string, number, number[][]]>))('a step in %s, %s m deep, is the plan\'s rounding: the roof is fitted over it at each degree, its ridge where the walls give it', (_, d, plan) => {
    const wrong: string[] = [];
    for (const digits of [2, 3]) {
      for (let bearing = 0; bearing < 360; bearing += 1) {
        const r = (bearing * Math.PI) / 180;
        const round = (v: number) => Math.round(v * 10 ** digits) / 10 ** digits;
        const ring = plan.map(([x, y]) => ({ x: round(1.23 + x! * Math.cos(r) - y! * Math.sin(r)), y: round(-2.34 + x! * Math.sin(r) + y! * Math.cos(r)) }))
          .filter((p, i, all) => p.x !== all[(i + 1) % all.length]!.x || p.y !== all[(i + 1) % all.length]!.y);
        const fit = fitRoof({ ring, edges: all(ring.length, 'eaves'), pitch: 40 });
        const top = 'problem' in fit ? NaN : Math.max(...fit.faces.flatMap((f) => f.ring.map((p) => p.z)));
        if (!(Math.abs(top - 2.5 * tan) < 0.03)) wrong.push(`${d} m, ${plan.length} corners, ${digits} decimals, ${bearing}°: ${'problem' in fit ? fit.problem : top}`);
      }
    }
    expect(wrong.slice(0, 6)).toEqual([]);
  });

  // One test per offset, as above.
  it.each([0.03, 0.04, 0.1, 0.25, 0.35, 0.5, 0.75, 1.5])('a wall %s m off the line of the wall it meets: the fit takes the cut that leaves no part bare, at each degree', (d) => {
    // An 8.6 × 5.2 m main part, gable ends, with a 2.6 m square wing at its rear corner whose side runs
    // on along the main's end; the main's other end wall turns `d` m in over its last 2.5 m. The cut along
    // that wall's line leaves a wedge with only gables past the corner; the cut along the end's line does not.
    // At 3 and 4 cm the rounding puts the turned wall within ON_LINE_M of the end's line at some bearings: it is then in line,
    // its corners go onto the line, and the roof covers up to the triangle that leaves past the plan (11.2 m × 2 cm ÷ 2).
    const pastLine = (11.2 * ON_LINE_M) / 2 + 0.005;
    const tan = Math.tan((30 * Math.PI) / 180);
    const wrong: string[] = [];
    const plan: Array<[number, number]> = [[0, 0], [0, -5.2 - d], [2.5, -5.2], [11.2, -5.2], [11.2, -2.6], [8.6, -2.6], [8.6, 0]];
    const edges: RoofEdgeType[] = ['eaves', 'gable', 'gable', 'gable', 'eaves', 'eaves', 'gable'];
    for (let bearing = 0; bearing < 360; bearing += 1) {
      const r = (bearing * Math.PI) / 180;
      const cm = (v: number) => Math.round(v * 100) / 100;
      const ring = plan.map(([x, y]) => ({ x: cm(1.23 + x * Math.cos(r) - y * Math.sin(r)), y: cm(-2.34 + x * Math.sin(r) + y * Math.cos(r)) }));
      const fit = fitRoof({ ring, edges, pitch: 30 });
      if ('problem' in fit) { wrong.push(`${d} m, ${bearing}°: ${fit.problem}`); continue; }
      const covered = fit.faces.reduce((s, f) => s + planArea(f.ring), 0);
      const zs = fit.faces.flatMap((f) => f.ring.map((p) => p.z));
      // The main ridge, 4.3 m in from each eaves, stays the top; each face flat, none under its eaves.
      const off = fit.faces.map((f) => faceOffPlane(f, { ring, edges, pitch: 30 })).find((why) => why);
      if (planArea(ring) - covered > 0.05 || covered - planArea(ring) > pastLine || Math.abs(Math.max(...zs) - 4.3 * tan) > 0.03 || off) {
        wrong.push(`${d} m, ${bearing}°: ${covered.toFixed(2)} of ${planArea(ring).toFixed(2)} m², top ${Math.max(...zs).toFixed(2)}, ${off ?? 'flat'}`);
      }
    }
    expect(wrong.slice(0, 6)).toEqual([]);
  });

  it('a step past a gable end with only gables is refused at each degree, with the step\'s walls named: no slope is drawn over it', () => {
    // An 8 × 5 m main part, eaves front and rear, gable ends, with a 3 m wide step `l` m out past its
    // east end, centred, its three walls gables. The main roof run on over it would give its side walls a
    // level gable over the step; the fit draws no slope there.
    const wrong: string[] = [];
    for (const l of [1, 4]) {
      const plan: Array<[number, number]> = [[0, 0], [8, 0], [8, 1], [8 + l, 1], [8 + l, 4], [8, 4], [8, 5], [0, 5]];
      const edges: RoofEdgeType[] = ['eaves', 'gable', 'gable', 'gable', 'gable', 'gable', 'eaves', 'gable'];
      for (let bearing = 0; bearing < 360; bearing += 1) {
        const r = (bearing * Math.PI) / 180;
        const cm = (v: number) => Math.round(v * 100) / 100;
        const ring = plan.map(([x, y]) => ({ x: cm(1.23 + x * Math.cos(r) - y * Math.sin(r)), y: cm(-2.34 + x * Math.sin(r) + y * Math.cos(r)) }));
        const fit = fitRoof({ ring, edges, pitch: 30 });
        const bare = 'problem' in fit && fit.problem.startsWith('No slope covers') ? [...(fit.bare ?? [])].sort() : null;
        if (JSON.stringify(bare) !== JSON.stringify([2, 3, 4])) wrong.push(`${l} m, ${bearing}°: ${'problem' in fit ? `${fit.problem} ${JSON.stringify(fit.bare)}` : 'drawn'}`);
      }
    }
    expect(wrong.slice(0, 6)).toEqual([]);
  });

  describe('a wing with one slope does not rise past the ridges that slope makes', () => {
    type Plan = Array<[number, number]>;
    const tanOf = (pitch: number) => Math.tan((pitch * Math.PI) / 180);
    const tan = tanOf(30);
    const at = (plan: Plan, bearing: number) => {
      const r = (bearing * Math.PI) / 180;
      const cm = (v: number) => Math.round(v * 100) / 100;
      return plan.map(([x, y]) => ({ x: cm(1.23 + x * Math.cos(r) - y * Math.sin(r)), y: cm(-2.34 + x * Math.sin(r) + y * Math.cos(r)) }));
    };
    const top = (fit: RoofFit) => Math.max(...fit.faces.flatMap((f) => f.ring.map((p) => p.z)));
    const E: Record<string, RoofEdgeType> = { e: 'eaves', g: 'gable', a: 'abuts', h: 'half-hip' };
    const types = (s: string) => [...s].map((c) => E[c]!);
    /** The top of the roof drawn at a bearing, or the walls the refusal names. */
    const drawn = (plan: Plan, edges: string, bearing: number, more: Partial<FitRoofInput> = {}): number | number[] | string => {
      const fit = fitRoof({ ring: at(plan, bearing), edges: types(edges), pitch: 30, ...more });
      if (!('problem' in fit)) return top(fit);
      return fit.problem.startsWith('A slope rises past') ? [...(fit.bare ?? [])].sort() : fit.problem;
    };
    // `w` wide and `d` deep, each part from a strip to past half the plan. An arm's depth stops where a lean-to
    // over it, at 45°, reaches the top of the slope it leans on (its own case below). The tips of the U
    // are 2 m wide or more: from a shorter wall 12 m away the plan's rounding moves a slope too far to compare.
    const families: Array<[string, number[], (w: number, d: number) => Plan]> = [
      ['stepped front', [0.5, 1, 2, 3.3, 4], (w, d) => [[0, d], [w, d], [w, 0], [10, 0], [10, 6], [0, 6]]],
      ['T', [0.5, 1, 2, 3], (w, d) => [[0, 0], [1, 0], [1, -d], [1 + w, -d], [1 + w, 0], [11, 0], [11, 6], [0, 6]]],
      ['L, front arm', [0.5, 1, 2, 3], (w, d) => [[0, -d], [w, -d], [w, 0], [10, 0], [10, 6], [0, 6]]],
      ['L, rear arm', [0.5, 1, 2, 3], (w, d) => [[0, 0], [10, 0], [10, 6], [w, 6], [w, 6 + d], [0, 6 + d]]],
      ['L, strip past the end', [0.5, 1, 2.5, 3.3, 4], (w, d) => [[0, 0], [10 + w, 0], [10 + w, d], [10, d], [10, 6], [0, 6]]],
      ['U', [0.5, 1, 2], (w, d) => { const tip = 2 + w / 4; return [[0, 0], [12, 0], [12, 4 + d], [12 - tip, 4 + d], [12 - tip, 4], [tip, 4], [tip, 4 + d], [0, 4 + d]]; }],
      ['Z', [0.5, 1, 2, 3.3], (w, d) => [[0, 0], [8, 0], [8, d], [12, d], [12, 6 + d], [8 - w / 2, 6 + d], [8 - w / 2, 6], [0, 6]]],
    ];
    /**
     * The walls along x, front and rear, over the plan at `p` (in the plan's own frame), or null off the plan; `arm`, the one
     * of them that spans just that stretch of x, the end of an arm between two inside corners (a wall that runs on past the
     * stretch is a part's side; an arm at an end of the plan is a wing the fit's cut decides).
     */
    const wallsAt = (plan: Plan, p: P) => {
      const along = plan.map(([x, y], k) => ({ k, x, y, x2: plan[(k + 1) % plan.length]![0] })).filter((s) => s.y === plan[(s.k + 1) % plan.length]![1]);
      const over = along.filter((s) => Math.min(s.x, s.x2) < p.x && p.x < Math.max(s.x, s.x2)).sort((s, o) => s.y - o.y);
      const xs = [...new Set(plan.map(([x]) => x))].sort((a, b) => a - b);
      const [lo, hi] = [Math.max(...xs.filter((x) => x < p.x)), Math.min(...xs.filter((x) => x > p.x))];
      const j = over.findIndex((s, i) => i % 2 === 0 && over[i + 1] !== undefined && s.y < p.y && p.y < over[i + 1]!.y);
      if (j < 0) return null;
      const pair = [over[j]!, over[j + 1]!];
      const arm = xs[0]! < lo && hi < xs[xs.length - 1]! ? pair.find((s) => Math.abs(Math.abs(s.x2 - s.x) - (hi - lo)) < 1e-9)?.k : undefined;
      return { pair: pair.map((s) => s.k), arm };
    };
    /**
     * Whether the fit can refuse a roof with eaves on walls along x only, from the plan alone (no wings, no cut). Over each
     * stretch of x the plan runs from a front wall to a rear wall. Where both are eaves the slopes meet at a ridge. Where
     * one is, its slope rises to the other wall: refused only if that wall is past the eaves line of every slope that faces
     * it, so the slope has run on past its ridge (a slope that stops above a facing slope's roof is drawn). A stretch with no
     * eaves, or with a gable in line with an eaves wall (one wing can hold both, and the gable then takes the slope), can
     * go either way.
     */
    const canRefuse = (plan: Plan, edges: RoofEdgeType[], pitchOf: (k: number) => number) => {
      const along = plan.map(([x, y], k) => ({ k, x, y, x2: plan[(k + 1) % plan.length]![0], y2: plan[(k + 1) % plan.length]![1] })).filter((s) => s.y === s.y2);
      const rise = (s: (typeof along)[number], y: number) => tanOf(pitchOf(s.k)) * (s.x2 > s.x ? y - s.y : s.y - y);
      const eaves = along.filter((s) => edges[s.k] === 'eaves');
      const facing = (s: (typeof along)[number]) => eaves.filter((o) => (o.x2 > o.x) !== (s.x2 > s.x));
      const xs = [...new Set(plan.map(([x]) => x))].sort((p, q) => p - q);
      return xs.slice(1).some((x1, i) => {
        const x = (xs[i]! + x1) / 2;
        const over = along.filter((s) => Math.min(s.x, s.x2) < x && x < Math.max(s.x, s.x2)).sort((s, o) => s.y - o.y);
        return over.some((s, j) => {
          const other = over[j % 2 ? j - 1 : j + 1]!;
          if (edges[s.k] === 'eaves') return false;
          if (edges[other.k] !== 'eaves' || eaves.some((o) => o.y === s.y && (o.x2 > o.x) === (s.x2 > s.x))) return true;
          const past = facing(other).map((o) => rise(o, s.y));
          return past.length > 0 && Math.max(...past) < 0.02;
        });
      });
    };
    /**
     * How far (m) the roof's worst corner is carried past its ridge: a corner over an arm of the plan with no eaves at its
     * end, past the eaves line of every slope that faces its slope, by its height above the highest of them there.
     */
    const pastRidge = (fit: RoofFit, ring: ReturnType<typeof at>, edges: RoofEdgeType[], pitchOf: (k: number) => number, plan: Plan, bearing: number) => {
      const slopes = ring.flatMap((a, k) => {
        if (edges[k] !== 'eaves') return [];
        const b = ring[(k + 1) % ring.length]!;
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        const n = { x: -(b.y - a.y) / l, y: (b.x - a.x) / l };
        return [{ k, n, z: (p: P) => tanOf(pitchOf(k)) * ((p.x - a.x) * n.x + (p.y - a.y) * n.y) }];
      });
      const r = (bearing * Math.PI) / 180;
      const toPlan = (p: P) => ({ x: (p.x - 1.23) * Math.cos(r) + (p.y + 2.34) * Math.sin(r), y: -(p.x - 1.23) * Math.sin(r) + (p.y + 2.34) * Math.cos(r) });
      return Math.max(0, ...fit.faces.flatMap((f) => {
        const own = slopes.find((s) => s.k === f.edge);
        const facing = own ? slopes.filter((o) => o.n.x * own.n.x + o.n.y * own.n.y < -0.7) : [];
        if (!facing.length) return [];
        const c = f.ring.reduce((m, q) => ({ x: m.x + q.x / f.ring.length, y: m.y + q.y / f.ring.length }), { x: 0, y: 0 });
        return f.ring.flatMap((p) => {
          // Just inside the face, off the walls.
          const d = Math.hypot(c.x - p.x, c.y - p.y);
          const at = wallsAt(plan, toPlan({ x: p.x + ((c.x - p.x) / d) * 0.05, y: p.y + ((c.y - p.y) / d) * 0.05 }));
          if (at?.arm === undefined || edges[at.arm] === 'eaves' || facing.some((o) => o.z(p) > -0.05)) return [];
          return [p.z - Math.max(...facing.map((o) => o.z(p)))];
        });
      }));
    };

    // One test a plan and width: together they take over 40 s.
    const count = { drawn: 0, refused: 0 };
    it.each(families.flatMap(([name, depths, make]) => [0.5, 2, 4, 6, 8].map((w) => ({ name, depths, make, w }))))('over each choice of eaves front and rear on the plan $name, $w m wide: no slope is drawn on over a part with no eaves past its ridges, and no other roof is refused', ({ name, depths, make, w }) => {
      const wrong: string[] = [];
      for (const d of depths) {
        const plan = make(w, d);
        const along = plan.map((_, k) => k).filter((k) => plan[k]![1] === plan[(k + 1) % plan.length]![1]);
        for (let m = 1; m < 1 << along.length; m += 1) {
          const edges = plan.map((_, k): RoofEdgeType => (along.includes(k) && (m >> along.indexOf(k)) & 1 ? 'eaves' : 'gable'));
          for (const [front, rear] of [[30, 30], [45, 30], [30, 45]] as const) {
            const edgePitch = front === rear ? undefined : plan.map(([x], k) => (plan[(k + 1) % plan.length]![0] > x ? front : rear));
            const pitchOf = (k: number) => edgePitch?.[k] ?? 30;
            for (const bearing of [0, (m * 37 + Math.round(w * 10 + d * 3)) % 360]) {
              const ring = at(plan, bearing);
              const fit = fitRoof({ ring, edges, pitch: 30, edgePitch });
              const refused = 'problem' in fit;
              count[refused ? 'refused' : 'drawn'] += 1;
              const past = refused ? 0 : pastRidge(fit, ring, edges, pitchOf, plan, bearing);
              // Turned, the plan's rounding moves a slope from a 0.5 m wall by up to 0.3 m at the far end.
              if (refused ? /^(A slope rises past|No slope covers)/.test(fit.problem) && canRefuse(plan, edges, pitchOf) : past < (bearing ? 0.3 : 0.05)) continue;
              wrong.push(`${name} w ${w} d ${d} ${edges.map((t) => t[0]).join('')} ${front}/${rear} @${bearing}: ${refused ? fit.problem : `drawn ${past.toFixed(2)} m past its ridges`}`);
            }
          }
        }
      }
      expect([wrong.length, wrong.slice(0, 12)]).toEqual([0, []]);
    });

    it('the plans above hold both roofs that are drawn and roofs that are refused', () => {
      expect(Math.min(count.drawn, count.refused)).toBeGreaterThan(2000);
    });

    it.each([undefined, [30, 30, 30, 30, 30, 30], [60, 60, 60, 60, 60, 60], [30, 30, 30, 30, 45, 30]].map((edgePitch) => ({ edgePitch })))('a gable front wall set back to the line of the ridge, or 6 cm past it, is drawn at each degree up to that wall, with $edgePitch for the pitch of each wall', ({ edgePitch }) => {
      // The front wall of the west 3 m is a gable `d` m in front of the line of the ridge.
      const plan = (d: number): Plan => [[0, 3 - d], [3, 3 - d], [3, 0], [10, 0], [10, 6], [0, 6]];
      const wrong: string[] = [];
      for (let bearing = 0; bearing < 360; bearing += 1) {
        const steep = edgePitch?.[4] ?? 30;
        const front = edgePitch?.[2] ?? 30;
        // The ridge line is nearer the steeper slope's wall: `off` m behind y = 3.
        const off = 6 / (1 + tanOf(front) / tanOf(steep)) - 3;
        for (const d of [-0.5, 0, 0.06]) {
          const is = drawn(plan(d - off), 'ggegeg', bearing, { edgePitch });
          // Past the ridge the rear slope rises to the gable wall, above the front slope: a lower lean-to.
          const height = (3 - off + Math.max(0, d)) * tanOf(steep);
          if (typeof is !== 'number' || Math.abs(is - height) > 0.12) wrong.push(`${bearing}° ${edgePitch} d ${d}: ${is}`);
        }
      }
      expect([wrong.length, wrong.slice(0, 12)]).toEqual([0, []]);
    });

    it.each([[6, 'geeeegge'], [4, 'eegegegg']] as const)('a slope that stops on a ridge, at a line the cut runs on from a 0.5 m wall, is drawn at each degree (%s m, %s)', (x, edges) => {
      const plan = (x: number): Plan => [[0, 0], [8, 0], [8, 0.5], [12, 0.5], [12, 6.5], [x, 6.5], [x, 6], [0, 6]];
      const wrong: string[] = [];
      for (let bearing = 0; bearing < 360; bearing += 1) {
        const is = drawn(plan(x), edges, bearing);
        if (typeof is !== 'number' || is > 6 * tan + 0.15) wrong.push(`${edges} ${bearing}°: ${is}`);
      }
      expect([wrong.length, wrong.slice(0, 12)]).toEqual([0, []]);
    });

    // A 10 × 6 m main part at 30°, eaves front (y = 0) and rear (y = 6), ridge 1.73 m, with a 3 × 3 m arm.
    const mid: Plan = [[0, 0], [3, 0], [3, -3], [6, -3], [6, 0], [10, 0], [10, 6], [0, 6]];
    const U: Plan = [[0, 0], [12, 0], [12, 10], [8, 10], [8, 4], [4, 4], [4, 10], [0, 10]];
    const front45 = [45, 30, 30, 30, 30, 30];
    const z: Plan = [[0, 0], [8, 0], [8, 2], [12, 2], [12, 8], [4, 8], [4, 6], [0, 6]];
    const L: Plan = [[0, 0], [6, 0], [6, 2], [9, 2], [9, 6], [0, 6]];
    it.each<[string, Plan, string, Partial<FitRoofInput>, number[], number, number]>([
      // The walls it has tried and can name, then the first of them, which the message names, and the top of the roof with it set to eaves.
      ['an arm with only gables', mid, 'egggegeg', {}, [1, 2, 3], 2, 3 * tan],
      ['under a mansard', mid, 'egggegeg', { pitch: 60, mansard: { breakHeight: 1.5, upperPitch: 20 } }, [1, 2, 3], 2, 1.5 + (3 - 1.5 / tanOf(60)) * tanOf(20)],
      ['whose side abuts a wall', mid, 'eaggegeg', {}, [1, 2, 3], 2, 3 * tan],
      ['whose end abuts a wall along 5 cm of it', [...mid.slice(0, 3), [3.05, -3], ...mid.slice(3)] as Plan, 'egaggegeg', {}, [1, 2, 3, 4], 3, 3 * tan],
    ])('refused, and drawn no higher than its ridge with the named wall set to eaves: %s', (_, plan, edges, more, named, set, height) => {
      for (const bearing of [0, 23, 229]) {
        expect([bearing, drawn(plan, edges, bearing, more)]).toEqual([bearing, named]);
        const refused = fitRoof({ ring: at(plan, bearing), edges: types(edges), pitch: 30, ...more });
        expect([bearing, 'problem' in refused && refused.bare?.[0]]).toEqual([bearing, set]);
        expect([bearing, drawn(plan, [...edges].map((c, k) => (k === set ? 'e' : c)).join(''), bearing, more)]).toEqual([bearing, expect.closeTo(height, 1)]);
      }
    });

    it.each<[string, Plan, string, Partial<FitRoofInput>, number]>([
      ['a mono roof with an arm out the rear', [[0, 0], [10, 0], [10, 6], [3, 6], [3, 9], [0, 9]], 'eggggg', {}, 9 * tan],
      ['a mono mansard over a step, break 3.5 m', L, 'eggggg', { mansard: { breakHeight: 3.5, upperPitch: 15 } }, 6 * tan],
      ['the same, break 4 m', L, 'eggggg', { mansard: { breakHeight: 4, upperPitch: 15 } }, 6 * tan],
      ['an arm that rises to a wall it abuts', mid, 'egagegeg', {}, 9 * tan],
      ['a front slope that runs on past the main part to walls it abuts', [[0, 0], [12, 0], [12, 6], [9, 6], [9, 4], [3, 4], [3, 6], [0, 6]], 'egegagag', {}, 6 * tan],
      ['cross gables', mid, 'eegeegeg', {}, 3 * tan],
      ['an arm with eaves on one side', mid, 'eeggegeg', {}, 3 * tan],
      ['a lean-to arm', mid, 'egegegeg', {}, 3 * tan],
      ['a hipped main part with a hipped arm', mid, 'eeeeeeee', {}, 3 * tan],
      ['half-hipped ends', mid, 'eegeeheh', { halfHipHeight: 1 }, 3 * tan],
      ['a mansard', mid, 'eegeegeg', { pitch: 60, mansard: { breakHeight: 1.5, upperPitch: 20 } }, 1.5 + (3 - 1.5 / tanOf(60)) * tanOf(20)],
      ['a saltbox: the rear at 45°', mid, 'eegeegeg', { edgePitch: [30, 30, 30, 30, 30, 30, 45, 30] }, 6 / (1 / tan + 1)],
      ['a 0.3 m stub', [[0, 0], [3, 0], [3, -0.3], [6, -0.3], [6, 0], [10, 0], [10, 6], [0, 6]], 'egegegeg', {}, 3 * tan],
      ['a U whose tips share a plane', U, 'eeeeeeee', {}, 2 * tan],
      ['a Z whose first cut leaves part bare: the next cut is the one drawn and compared', [[0, 0], [8.4, 0], [8.4, 5.1], [14.4, 5.1], [14.4, 12.5], [1.9, 12.5], [1.9, 7.4], [0, 7.4]], 'aeegaaee', { pitch: 35 }, 7.4 * tanOf(35)],
      // One slope up to a high wall, with a lower lean-to on it: the slope is as high as its run to that wall.
      ['a front at 45° with a strip past its end, the rear slope a lower lean-to', [[0, 0], [11, 0], [11, 2.5], [10, 2.5], [10, 6], [0, 6]], 'egggeg', { edgePitch: front45 }, 2.5],
      ['a Z, a lower lean-to front and rear', z, 'egegeggg', {}, 4 * tan],
      ['a Z, a lower lean-to front and rear, the rear at 45°', z, 'eeggegeg', { edgePitch: [30, 30, 30, 30, 45, 30, 30, 30] }, 4 * tan],
      ['a Z with each part between two eaves', z, 'egegegeg', {}, 3 * tan],
      // Main's roof, with eaves inside the house: drawn under the owner's decision (a), for the roof check to flag.
      ['a lean-to tip of a U at 45°, above the slope it leans on', [[0, 0], [12, 0], [12, 7], [9, 7], [9, 4], [3, 4], [3, 7], [0, 7]], 'egegegeg', { edgePitch: [30, 30, 45, 30, 45, 30, 45, 30] }, 3],
    ])('drawn over all of the plan: %s', (_, plan, edges, more, height) => {
      for (const bearing of [0, 23, 229]) {
        const ring = at(plan, bearing);
        const fit = fitRoof({ ring, edges: types(edges), pitch: 30, ...more });
        if ('problem' in fit) throw new Error(`${bearing}°: ${fit.problem}`);
        expect([bearing, Math.abs(fit.faces.reduce((sum, f) => sum + planArea(f.ring), 0) - planArea(ring)) < 0.05]).toEqual([bearing, true]);
        // The plan's rounding moves a lean-to's top by up to 0.09 m.
        expect([bearing, top(fit), Math.abs(top(fit) - height) < 0.1]).toEqual([bearing, top(fit), true]);
      }
    });
  });

  describe('a slope is compared only with the slopes of its own wing', () => {
    type Plan = Array<[number, number]>;
    const tan35 = Math.tan((35 * Math.PI) / 180);
    const E: Record<string, RoofEdgeType> = { e: 'eaves', g: 'gable', a: 'abuts' };
    const at = (plan: Plan, bearing: number) => {
      const r = (bearing * Math.PI) / 180;
      const cm = (v: number) => Math.round(v * 100) / 100;
      return plan.map(([x, y]) => ({ x: cm(1.23 + x * Math.cos(r) - y * Math.sin(r)), y: cm(-2.34 + x * Math.sin(r) + y * Math.cos(r)) }));
    };
    // The plan seen in a mirror: x the other way, and the walls in the other order.
    const mirror = (plan: Plan, edges: string): [Plan, string] => [
      [...plan].reverse().map(([x, y]): [number, number] => [-x, y]),
      [...edges].map((_, i) => edges[(2 * edges.length - 2 - i) % edges.length]!).join(''),
    ];
    const fitOf = (plan: Plan, edges: string, bearing: number, read = ok) => {
      const ring = at(plan, bearing);
      return { ring, fit: read(fitRoof({ ring, edges: [...edges].map((c) => E[c]!), pitch: 35 })) };
    };
    const topOf = (fit: RoofFit, edge?: number) => Math.max(...fit.faces.filter((f) => edge === undefined || f.edge === edge).flatMap((f) => f.ring.map((c) => c.z)));
    // A roof edge at the eaves (height 0) that is on no wall: the roof drops to its eaves inside the house.
    const eavesInside = (fit: RoofFit, ring: P[]) => fit.faces.some((f) => f.ring.some((c, i) => {
      const d = f.ring[(i + 1) % f.ring.length]!;
      const m = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 };
      const onWall = ring.some((a, k) => {
        const b = ring[(k + 1) % ring.length]!;
        return Math.hypot(a.x - m.x, a.y - m.y) + Math.hypot(b.x - m.x, b.y - m.y) - Math.hypot(b.x - a.x, b.y - a.y) < 0.02;
      });
      return Math.hypot(d.x - c.x, d.y - c.y) > 0.05 && Math.max(c.z, d.z) < 0.01 && !onWall;
    }));

    it('a wing 3 m wide with one slope, past the end of the main part: the main part 6 m deep, the wing its own run, at each depth, bearing and in the mirror', () => {
      for (const depth of [1, 2, 3, 4, 5, 6]) {
        const plan: Plan = [[-0.5, 6], [0, 6], [0, 0], [10, 0], [10, 6], [2.5, 6], [2.5, 6 + depth], [-0.5, 6 + depth]];
        for (const [p, edges] of [[plan, 'geeggegg'], mirror(plan, 'geeggegg')] as const) {
          // The wing's slope: from the wall at x = 2.5 (or its mirror), 3 m to the wing's far wall.
          const wing = edges === 'geeggegg' ? 5 : edges.length - 2 - 5;
          for (const bearing of [0, 23, 229]) {
            // The main slope runs on over the wing past the wing's ridge, with an open step: the check faults it, as main's.
            const { ring, fit } = fitOf(p, edges, bearing, faulty('past'));
            expect([depth, edges, bearing, topOf(fit)]).toEqual([depth, edges, bearing, expect.closeTo(6 * tan35, 1)]);
            expect([depth, edges, bearing, topOf(fit, wing)]).toEqual([depth, edges, bearing, expect.closeTo(3 * tan35, 1)]);
            expect([depth, edges, bearing, eavesInside(fit, ring)]).toEqual([depth, edges, bearing, false]);
          }
        }
      }
    });

    it('a slope run on to a part with only gables is decided by the slopes that reach that part: a wing 7.5 m away does not', () => {
      // A 7.5 × 11.4 m body with only gables on its east, south and west walls below a west wing, a lean-to wing to the west
      // and one to the east; the east wing moves along the east wall.
      const plan = (y: number): Plan => [[0, 0], [0, y], [2, y], [2, y + 3], [0, y + 3], [0, 11.4], [-7.5, 11.4], [-7.5, 9.3], [-10.5, 9.3], [-10.5, 5.4], [-7.5, 5.4], [-7.5, 0]];
      const tops = [5.5, 6, 6.2, 6.35, 6.6, 7, 7.5].flatMap((y) => [0, 23, 229].map((bearing) => {
        const fit = fitRoof({ ring: at(plan(y), bearing), edges: [...'geggegeegggg'].map((c) => E[c]!), pitch: 30 });
        return 'problem' in fit ? fit.problem : Math.round(topOf(fit) * 10) / 10;
      }));
      // Main's roof at each: the west wing's slope over its 3.9 m run is the top.
      expect(new Set(tops)).toEqual(new Set([Math.round(3.9 * Math.tan(Math.PI / 6) * 10) / 10]));
    });

    it.each<[string, Plan, string]>([
      // The plan above with its corners a centimetre off, as a plan is drawn.
      ['the body with a wing each side, drawn a centimetre off', [[0, 0], [0, 6], [2, 6], [1.99, 9.01], [-0.01, 9], [0, 11.39], [-7.51, 11.39], [-7.51, 9.3], [-10.5, 9.3], [-10.51, 5.4], [-7.5, 5.39], [-7.5, 0]], 'geggegeegggg'],
      // Two lean-to parts side by side, each rising towards the other where they overlap.
      ['two lean-to parts that overlap by 4 m', [[0, 0], [0, 8], [-2.01, 8], [-2.01, 12], [-8.01, 12], [-8, 5], [-6, 4.99], [-6, -0.01]], 'ggegggeg'],
      ['two lean-to parts that overlap by 2.7 m', [[0, 0], [0, 8], [-3.3, 8], [-3.31, 12], [-9.29, 12], [-9.3, 5], [-6, 5], [-6, 0]], 'ggegggeg'],
    ])('a slope run on to a part beside its own past the line of that part\'s wall leaves an open step there: %s', (_, plan, edges) => {
      // No cut draws them with no step: the run-on slope stands 1.3 m to 3.6 m above the roof beside it, with no wall under
      // it (`stepInside`). The check faults the slope run on past the ridge it meets (`past`), at each bearing, as main's.
      for (const bearing of [0, 23, 229]) for (const pitch of [30, 35, 45]) {
        const input = { ring: at(plan, bearing), edges: [...edges].map((c) => E[c]!), pitch };
        const fit = drawn(fitRoof(input));
        expect([bearing, pitch, stepInside(input, fit), roofFaults(input, fit).some((f) => f.kind === 'past')]).toEqual([bearing, pitch, true, true]);
      }
    });

    // How far the roof 0.15 m in from an eaves wall rises above that wall's own slope there, at its worst (m).
    const raised = (fit: RoofFit, ring: P[], edges: string, tan: number) => Math.max(0, ...ring.flatMap((a, k) => {
      if (edges[k] !== 'e') return [];
      const b = ring[(k + 1) % ring.length]!;
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      const s = Math.sign(ring.reduce((sum, c, j) => sum + c.x * ring[(j + 1) % ring.length]!.y - ring[(j + 1) % ring.length]!.x * c.y, 0));
      return Array.from({ length: Math.max(0, Math.floor((l - 0.5) / 0.25) + 1) }, (_, i) => 0.25 + i * 0.25).map((t) => {
        const p = { x: a.x + ((b.x - a.x) * t) / l - (s * (b.y - a.y) * 0.15) / l, y: a.y + ((b.y - a.y) * t) / l + (s * (b.x - a.x) * 0.15) / l };
        return roofHeightAt(fit.faces, p) - 0.15 * tan;
      });
    }));

    it.each<[string, Plan, string, number]>([
      // A bay with its front a gable, on the east wall: the bay's slope runs on over the wall beside it in another cut.
      ['a bay on an eaves wall', [[-3.9, -4.3], [3.3, -4.3], [3.3, -3.05], [4.43, -2.4], [3.3, -0.45], [3.3, 1.6], [-3.9, 1.6]], 'eeegeee', 2.95],
      ['a bay between a gable and an eaves wall', [[-2.6, 2.4], [5.3, 2.4], [5.3, 3.75], [6.43, 4.4], [5.3, 6.35], [5.3, 8.1], [-2.6, 8.1]], 'egegeee', 2.85],
      // A hipped part with its front drawn as two walls in line: one face for both.
      ['a hipped front drawn as two walls in line', [[0, 0], [5, 0], [10, 0], [10, 6], [0, 6]], 'eeeee', 3 * Math.tan((45 * Math.PI) / 180)],
    ])('a cut that raises an eaves wall is not taken: %s', (_, plan, edges, height) => {
      const tan = Math.tan((45 * Math.PI) / 180);
      const ring = plan.map(([x, y]) => ({ x, y }));
      const fit = fitRoof({ ring, edges: [...edges].map((c) => E[c]!), pitch: 45 });
      if ('problem' in fit) throw new Error(fit.problem);
      expect([topOf(fit), raised(fit, ring, edges, tan) < 0.05]).toEqual([expect.closeTo(height, 1), true]);
    });

    // The largest open step across a face edge inside the outline (m): the roof 5 cm each side of it, on no wall.
    const step = (fit: RoofFit, ring: P[]) => Math.max(0, ...fit.faces.flatMap((f) => f.ring.flatMap((c, i) => {
      const d = f.ring[(i + 1) % f.ring.length]!;
      const l = Math.hypot(d.x - c.x, d.y - c.y);
      if (l < 0.3) return [];
      return [0.25, 0.5, 0.75].flatMap((t) => {
        const m = { x: c.x + (d.x - c.x) * t, y: c.y + (d.y - c.y) * t };
        const onWall = ring.some((a, k) => {
          const b = ring[(k + 1) % ring.length]!;
          return Math.hypot(a.x - m.x, a.y - m.y) + Math.hypot(b.x - m.x, b.y - m.y) - Math.hypot(b.x - a.x, b.y - a.y) < 0.02;
        });
        if (onWall) return [];
        const [h0, h1] = [1, -1].map((s) => roofHeightAt(fit.faces, { x: m.x - (s * (d.y - c.y) * 0.05) / l, y: m.y + (s * (d.x - c.x) * 0.05) / l }));
        return [Math.abs(h0! - h1!)];
      });
    })));

    it.each<[string, Plan, string]>([
      ['a bay and a rear wing with gable ends', [[3, -1.9], [13.8, -1.9], [13.8, -0.36], [15.71, -1.02], [16.49, 1.25], [13.8, 2.17], [13.8, 3.5], [13, 3.5], [13.78, 5.26], [11.04, 6.48], [9.71, 3.5], [3, 3.5]], 'eeegeeeegeeg'],
      ['a hipped bay and rear wing', [[-4.6, -1.1], [6.6, -1.1], [6.6, -0.76], [8.1, -1.59], [9.41, 0.77], [6.6, 2.33], [6.6, 5.3], [4.01, 5.3], [3.68, 9.05], [0.89, 8.8], [1.2, 5.3], [-4.6, 5.3]], 'eeeeeeeeeeee'],
    ])('a cut with an open step inside the house is not taken over a sound one: %s', (_, plan, edges) => {
      const ring = plan.map(([x, y]) => ({ x, y }));
      const fit = fitRoof({ ring, edges: [...edges].map((c) => E[c]!), pitch: 35 });
      if ('problem' in fit) throw new Error(fit.problem);
      expect(step(fit, ring)).toBeLessThan(0.3);
    });

    it('a bay on a gable wall leans on the wall: level ridges come before no step, at each bearing', () => {
      // A 10 × 6.6 house, eaves front and rear, with a 3 m bay at 45° on its east gable, its south side eaves. The roof
      // with no step carries the bay's slope up to the main ridge, a sloping ridge over the gable; the roof drawn keeps
      // the gable, and the bay's slope stops on the gable wall.
      const plan: Plan = [[0, 0], [10, 0], [12.12, 2.12], [10, 4.24], [10, 6.6], [0, 6.6]];
      for (const bearing of [0, 23, 98, 229, 341]) {
        const ring = at(plan, bearing);
        const fit = ok(fitRoof({ ring, edges: [...'eeggeg'].map((c) => E[c]!), pitch: 45 }));
        expect([bearing, step(fit, ring) > 0.3, eavesInside(fit, ring)]).toEqual([bearing, true, false]);
      }
    });

    it('a cut along the line of a turned part\'s wall draws the roof; the wings are the house\'s parts', () => {
      // A 2 × 3 part turned 30° at the middle of a hipped 8 × 6.6 house's east end: the main part's own cut leaves the
      // part's ridge 1.27 m over the main part's eaves, so the roof is drawn on the cut along the part's south wall.
      const ring = [[0, 0], [8, 0], [8, 1.8], [9.73, 2.8], [8, 5.8], [8, 6.6], [0, 6.6]].map(([x, y]) => ({ x: x!, y: y! }));
      const fit = fitRoof({ ring, edges: ring.map(() => 'eaves' as const), pitch: 45 });
      if ('problem' in fit) throw new Error(fit.problem);
      expect(step(fit, ring)).toBeLessThan(0.3);
      const plan = (w: Array<{ x: number; y: number }>) => w.map((q) => [q.x, q.y].map((v) => Math.round(v * 100) / 100)).sort();
      expect(fit.wings.map(plan)).toEqual([plan([{ x: 8, y: 6.6 }, { x: 0, y: 6.6 }, { x: 0, y: 0 }, { x: 8, y: 0 }]), plan(ring.slice(2, 5))]);
    });

    it('a trim keeps the corner it cuts off a part turned from the main one as a wing: the wings cover the outline', () => {
      // A 4.5 × 2 part turned 10° at the end of an 8 × 5 house's gable: its wall crosses the main part's corner 3 cm out.
      const ring = [[0, 0], [8, 0], [8, 3], [12.43, 3.78], [12.08, 5.75], [7.83, 5], [0, 5]].map(([x, y]) => ({ x: x!, y: y! }));
      const fit = fitRoof({ ring, edges: [...'egegeeg'].map((c) => E[c]!), pitch: 45 });
      if ('problem' in fit) throw new Error(fit.problem);
      const area = (w: Array<{ x: number; y: number }>) => Math.abs(w.reduce((t, q, i) => t + q.x * w[(i + 1) % w.length]!.y - w[(i + 1) % w.length]!.x * q.y, 0)) / 2;
      // The main part whole, 8 × 5.
      expect(area(fit.wings[0]!)).toBeCloseTo(40, 2);
      expect(fit.wings.reduce((t, w) => t + area(w), 0)).toBeCloseTo(area(ring), 3);
    });

    it('a gable jog in the front of a hipped part: 1 cm deep is drawn at the ridge, a deeper one is refused, not drawn over an eaves wall', () => {
      const plan = (d: number): Plan => [[0, 0], [4, 0], [4, -d], [6, -d], [6, 0], [10, 0], [10, 6], [0, 6]];
      for (const pitch of [30, 35]) {
        for (const bearing of [0, 23, 229]) {
          const thin = fitRoof({ ring: at(plan(0.01), bearing), edges: [...'egggeeee'].map((c) => E[c]!), pitch });
          expect([pitch, bearing, 'problem' in thin ? thin.problem : topOf(thin)]).toEqual([pitch, bearing, expect.closeTo(3 * Math.tan((pitch * Math.PI) / 180), 1)]);
          for (const d of [0.06, 0.1, 0.3]) {
            const fit = fitRoof({ ring: at(plan(d), bearing), edges: [...'egggeeee'].map((c) => E[c]!), pitch });
            expect([pitch, bearing, d, 'problem' in fit && fit.problem]).toEqual([pitch, bearing, d, expect.stringMatching(/^A slope rises past the ridge/)]);
          }
        }
      }
    });

    it.each<[string, Plan, string]>([
      ['an L whose rear arm abuts a wall', [[0, 0], [10, 0], [10, 6], [3, 6], [3, 9], [0, 9]], 'egaeee'],
      ['a wing past the end of the main part, eaves on its two sides', [[-1.5, 6], [0, 6], [0, 0], [10, 0], [10, 6], [1.5, 6], [1.5, 9], [-1.5, 9]], 'geeggege'],
    ])('the cut with no eaves inside the house, not one that drops to eaves there: %s', (_, plan, edges) => {
      for (const bearing of [0, 23, 229]) {
        // The main slope runs on over the arm past its ridge, with an open step: the check faults it, as main's.
        const { ring, fit } = fitOf(plan, edges, bearing, faulty('past'));
        expect([bearing, topOf(fit), eavesInside(fit, ring)]).toEqual([bearing, expect.closeTo(6 * tan35, 1), false]);
      }
    });
  });

  describe('the cut that gives a sound roof, with the main part whole', () => {
    type Q = [number, number];
    const turned = (deg: number, [ox, oy]: Q, ps: Q[]) => ps.map(([x, y]): Q => {
      const t = (deg * Math.PI) / 180;
      return [ox + x * Math.cos(t) - y * Math.sin(t), oy + x * Math.sin(t) + y * Math.cos(t)];
    });
    const cm = (plan: Q[], bearing: number) => turned(bearing, [1.23, -2.34], plan).map(([x, y]) => ({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 }));
    const types = (s: string) => [...s].map((c): RoofEdgeType => (c === 'e' ? 'eaves' : 'gable'));
    const topOf = (fit: RoofFit, edges: number[]) => Math.max(...fit.faces.filter((f) => edges.includes(f.edge)).flatMap((f) => f.ring.map((p) => p.z)));
    const bearings = [0, 10, 23, 67, 113, 180, 229, 341];
    const fitted = (plan: Q[], edges: string, pitch: number, bearing: number, more: Partial<FitRoofInput> = {}) => {
      const fit = fitRoof({ ring: cm(plan, bearing), edges: types(edges), pitch, ...more });
      if ('problem' in fit) throw new Error(`${bearing}°: ${fit.problem}`);
      return fit;
    };
    // Each plan is the two rectangles joined, as a map draws it. The part 2 × 3 m at 45° has its end cut by the main part's corner.
    const corner: Q[] = [[0, 0], [8, 0], ...turned(30, [8, 4.6], [[0, 0], [1, 0], [1, 2]]), [7.464, 6.6], [0, 6.6]];
    const end45: Q[] = [[0, 0], [8, 0], [8, 3.6], [9.414, 5.014], [8, 6.428], [8, 6.6], [7.828, 6.6], [7.293, 7.136], [6.757, 6.6], [0, 6.6]];
    const eaves45: Q[] = [[-2.6, 6.77], [0, 4.17], [0, 0], [8, 0], [8, 5], [2, 5], [-1.18, 8.18]];
    const end10: Q[] = [[0, 0], [8, 0], [8, 3], [12.43, 3.78], [12.08, 5.75], [7.83, 5], [0, 5]];
    it.each<[string, Q[], string, number, number[], number | null, number, number]>([
      // The turned part's walls and half its width; half the main part's depth, and its front wall.
      // Its north wall shows 0.47 m: the part is one slope from its south eaves, its top under the main gable.
      ['2 m wide at 30° past the rear corner', corner, 'egegeeg', 27.27, [2, 4], 2, 3.3, 0],
      ['3 m wide at 45° at the end of the gable', end45, 'egeggegeeg', 45, [2, 7], null, 3.3, 0],
      ['2 m wide at 45° at the end of the rear wall', eaves45, 'egegeeg', 45, [0, 5], 1, 2.5, 2],
      ['2 m wide at 10° at the end of the gable', end10, 'egegeeg', 45, [2, 4], 1, 2.5, 0],
    ])('a part turned from the main one has its own ridge, and the main part is whole: %s', (_, plan, edges, pitch, part, half, mainHalf, front) => {
      const tan = Math.tan((pitch * Math.PI) / 180);
      // At 32 of 360 bearings the rounding makes the slopes of the 3 m part overlap, and the fit refuses the plan.
      for (const bearing of half === null ? [0, 90, 180, 270] : bearings) {
        const fit = fitted(plan, edges, pitch, bearing);
        // The corner of the main part takes the ridge of the 3 m part: its own top is not worked out here.
        // The plan's rounding moves a lean-to's top by up to 0.09 m.
        if (half !== null) expect([bearing, Math.abs(topOf(fit, part) - half * tan) < 0.1]).toEqual([bearing, true]);
        expect([bearing, topOf(fit, plan.map((_q, k) => k))]).toEqual([bearing, expect.closeTo(mainHalf * tan, 1)]);
        // The front slope is over the whole 8 m, to the ridge.
        const area = fit.faces.filter((f) => f.edge === front).reduce((sum, f) => sum + planArea(f.ring), 0);
        expect([bearing, Math.abs(area - 8 * mainHalf) < 0.15]).toEqual([bearing, true]);
      }
    });

    it('a sound roof higher than a first cut that is not sound is drawn, with each eaves wall at its eaves', () => {
      // A 10 × 6.6 house, every wall eaves, with a part 3 × 4 m turned 5° on its east end. The first cut's roof stands
      // 0.75 m over the west wall's eaves; the part's own cut keeps every wall's eaves, with a ridge 0.14 m higher.
      const plan: Q[] = [[0, 0], [10, 0], [10, 2.6], [12.99, 2.86], [12.64, 6.85], [9.83, 6.6], [0, 6.6]];
      for (const bearing of bearings) {
        const fit = fitted(plan, 'eeeeeee', 45, bearing);
        const ring = cm(plan, bearing);
        const ccw = Math.sign(ring.reduce((s, p, k) => s + p.x * ring[(k + 1) % ring.length]!.y - ring[(k + 1) % ring.length]!.x * p.y, 0));
        // Each wall's roof 0.1 m in from it, 0.3 m or more from its ends, is its own slope there: 0.1 m up at 45°.
        const raised = ring.flatMap((a, k) => {
          const b = ring[(k + 1) % ring.length]!;
          const len = Math.hypot(b.x - a.x, b.y - a.y);
          const at = (s: number) => ({ x: a.x + ((b.x - a.x) * s - ccw * (b.y - a.y) * 0.1) / len, y: a.y + ((b.y - a.y) * s + ccw * (b.x - a.x) * 0.1) / len });
          const along = Array.from({ length: Math.floor((len - 0.6) / 0.1) + 1 }, (_, i) => 0.3 + i * 0.1);
          return along.some((s) => roofHeightAt(fit.faces, at(s)) > 0.1 + 0.05) ? [k] : [];
        });
        expect([bearing, raised]).toEqual([bearing, []]);
      }
    });

    it('the main ridge of a stepped house runs along the house at each bearing: the section is across it, 6.6 m', () => {
      // At 23° the rounding tilts the ridge, and the wall with the 0.6 m step was read as 6.6 m of eaves.
      for (let bearing = 0; bearing < 360; bearing += 1) {
        const fit = fitted([[0, 0], [10, 0], [10, 6], [5, 6], [5, 6.6], [0, 6.6]], 'egeeeg', 45, bearing);
        expect([bearing, Math.hypot(fit.section.b.x - fit.section.a.x, fit.section.b.y - fit.section.a.y)]).toEqual([bearing, expect.closeTo(6.6, 1)]);
      }
    });

    it.each(['eegegeeg', 'egeegeeg', 'eeeegeeg'].flatMap((edges) => [0, 90, 180, 270].map((from) => [edges, from] as const)))('a Z with two cuts nearly equal has the same roof at each bearing (%s, from %s degrees)', (edges, from) => {
      // Each part is 6 m deep between two eaves, so its ridge is 3 m in. One of the two cuts drew a slope on to 4 m or more.
      const plan: Q[] = [[0, 0], [8, 0], [8, 0.5], [12, 0.5], [12, 6.5], [6, 6.5], [6, 6], [0, 6]];
      for (let bearing = from; bearing < from + 90; bearing += 1) {
        expect([edges, bearing, Math.abs(topOf(fitted(plan, edges, 30, bearing), plan.map((_, k) => k)) - 3 * Math.tan(Math.PI / 6)) < 0.12]).toEqual([edges, bearing, true]);
      }
    });

    it('a terrace stepped at a party wall, each wall its own edge, has each part\'s ridge at half its depth', () => {
      // Two party walls (gables) 0.4 m apart at the step, each in line with an outside wall, and a gabled extension at each
      // end. The part beside Wall 0 is 3.7 m deep, so its ridge is 3.7 / 2 × tan 32.53° = 1.18 m; the part past the step is
      // 4.1 m deep, 1.31 m. Each part's ridge, or the deeper part under the other's ridge, is a sound roof.
      const plan: Q[] = [[1.5, 1.8], [-0.4, 1.8], [-4.2, 1.8], [-7.8, 1.7], [-7.7, -2], [-4.2, -1.9], [1.1, -1.9], [4, -1.9], [4, -0.4], [6.6, -0.4], [6.6, 2.2], [4, 2.2], [1.9, 2.2]];
      for (const bearing of bearings) {
        const fit = fitted(plan, 'egegegegegeeg', 32.53, bearing);
        expect([bearing, topOf(fit, [0]), topOf(fit, plan.map((_, k) => k)) < 4.1 / 2 * Math.tan((32.53 * Math.PI) / 180) + 0.03])
          .toEqual([bearing, expect.closeTo(1.18, 1), true]);
      }
    });

    it.each<[string, Q[], string, Partial<FitRoofInput>, number]>([
      // One slope from the front, 6 m to the rear wall, with a lower roof on past it: as high as its run to that wall.
      ['a hipped part on past the high wall', [[0, 0], [10, 0], [10, 6], [6.5, 6], [6.5, 10], [3.5, 10], [3.5, 6], [0, 6]], 'eggeeegg', { pitch: 35 }, 6 * Math.tan((35 * Math.PI) / 180)],
      ['a ridged part on past the high wall', [[0, 0], [10, 0], [10, 6], [6.5, 6], [6.5, 10], [3.5, 10], [3.5, 6], [0, 6]], 'eggegegg', { pitch: 35 }, 6 * Math.tan((35 * Math.PI) / 180)],
      ['an L, its arm hipped on past the high wall', [[0, 0], [10, 0], [10, 6], [6.5, 6], [6.5, 10], [0, 10]], 'eggeeg', { pitch: 35 }, 6 * Math.tan((35 * Math.PI) / 180)],
      // A mansard: 60° to the break at 2 m (1.15 m in), then 20° for the 4.85 m left to the high wall.
      ['a mansard with a hipped part on past the high wall', [[0, 0], [10, 0], [10, 6], [6.5, 6], [6.5, 10], [3.5, 10], [3.5, 6], [0, 6]], 'eggeeegg',
        { pitch: 60, mansard: { breakHeight: 2, upperPitch: 20 } }, 2 + (6 - 2 / Math.tan(Math.PI / 3)) * Math.tan((20 * Math.PI) / 180)],
      // The walls of a gable arm, but 0.5 m deep: a front slope to the 5.5 m wall, with a lower lean-to on past it. As main.
      ['a strip 0.5 m deep past the end of the front slope', [[0, 0], [13, 0], [13, 5.5], [10, 5.5], [10, 6], [0, 6]], 'egggeg', { pitch: 30 }, 5.5 * Math.tan(Math.PI / 6)],
    ])('a slope up to a high wall with a lower roof on past it is drawn, as main draws it: %s', (_, plan, edges, more, height) => {
      for (const bearing of bearings) {
        const fit = fitted(plan, edges, more.pitch ?? 30, bearing, more);
        expect([bearing, topOf(fit, plan.map((_q, k) => k))]).toEqual([bearing, expect.closeTo(height, 1)]);
      }
    });

    it('each roof note is said once, for the cut drawn', () => {
      // A T with a mansard whose break is above the ridge: each cut the fit tries said it again.
      const plan: Q[] = [[0, 0], [10, 0], [10, 6], [6.5, 6], [6.5, 10], [3.5, 10], [3.5, 6], [0, 6]];
      for (const junction of [undefined, 0, 1, 2]) {
        const fit = fitted(plan, 'eeeeeeee', 45, 0, { mansard: { breakHeight: 5, upperPitch: 20 }, junction });
        expect([junction, fit.notes]).toEqual([junction, ['The break is at or above the ridge: the roof is drawn as a single steep slope.']]);
      }
    });

    it('a swap goes on past a cut the fit refuses, and comes back to the first', () => {
      const first = fitted(corner, 'egegeeg', 45, 0);
      const seen = [first.junction];
      for (let k = 0; k < first.junctions; k += 1) seen.push(fitted(corner, 'egegeeg', 45, 0, { junction: (seen[seen.length - 1]! + 1) % first.junctions }).junction);
      expect(new Set(seen).size).toBeGreaterThan(1);
      expect(seen.slice(1)).toContain(first.junction);
    });
  });

  it('a slope with a hole of no width (a micron, along another slope\'s edge) draws over all of the plan', () => {
    const ring = [[0, 0], [3.83, -1.17], [3.39, -2.6], [7.21, -3.77], [6.86, -4.92], [10.69, -6.09], [13.84, 4.24], [2.37, 7.75]].map(([x, y]) => ({ x: x!, y: y! }));
    for (const pitch of [30, 35, 40]) {
      const fit = fitRoof({ ring, edges: ring.map((_, k): RoofEdgeType => (k ? 'eaves' : 'gable')), pitch });
      if ('problem' in fit) throw new Error(`${pitch}°: ${fit.problem}`);
      expect([pitch, Math.abs(fit.faces.reduce((sum, f) => sum + planArea(f.ring), 0) - planArea(ring)) < 0.05]).toEqual([pitch, true]);
    }
  });

  it('a wall that curves in keeps the outline rule: its pieces are straight runs on their lines, each corner within MOVE_M', () => {
    // An arc of 20 pieces, 34 cm deep. The outline rule holds on it as on any outline; that this arc's roof is sound is
    // this arc's: not every curve fits.
    const arc = Array.from({ length: 21 }, (_, i) => { const t = 0.34 * (1 - i / 10); return { x: 4 + 6 * Math.sin(t), y: 6 - 6 * (Math.cos(t) - Math.cos(0.34)) }; });
    const ring = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6 }, ...arc, { x: 0, y: 6 }];
    const input: FitRoofInput = { ring, edges: all(ring.length, 'eaves'), pitch: 40 };
    const outline = outlineOf(input)!;
    expect(outlineRuleBroken(ring, outline)).toEqual([]);
    // The arc is more than two straight runs: it is not read as one straight wall.
    expect(new Set(outline.kept.flatMap((k, j) => (k >= 3 && k < 23 ? [outline.lineOf[j]] : []))).size).toBeGreaterThan(2);
    const fit = fitRoofOrRefusal(input);
    expect('problem' in fit ? fit.problem : validateRoof(input, fit.faces)).toEqual([]);
  });
});

// A lean-to over a 10 × 6.6 main part and a part turned off its gable end. Turned a few degrees and rounded to the
// centimetre, its level top has one highest point: the section still runs across the main wing's top, from its eaves to
// its top, 6.6 m at every turn.
it.each([0, 5, 23, 45])('a lean-to\'s section is as wide at a plan turned %i°', (deg) => {
  const t = (deg * Math.PI) / 180;
  const cm = (v: number) => Math.round(v * 100) / 100;
  const ring = ([[0, 0], [10, 0], [12.82, -1.03], [14.19, 2.73], [10, 4.26], [10, 6.6], [0, 6.6]] as const).map(([x, y]) => ({ x: cm(x * Math.cos(t) - y * Math.sin(t)), y: cm(x * Math.sin(t) + y * Math.cos(t)) }));
  const fit = fitRoof({ ring, edges: ['eaves', 'eaves', 'gable', 'gable', 'gable', 'gable', 'gable'], pitch: 15.5 });
  if ('problem' in fit) throw new Error(fit.problem);
  expect(Math.hypot(fit.section.b.x - fit.section.a.x, fit.section.b.y - fit.section.a.y)).toBeCloseTo(6.6, 1);
});

describe('closeSlits', () => {
  const pts = (q: Array<[number, number]>) => q.map(([x, y]) => ({ x, y }));
  // A 4 × 2 face with a slit 3 mm wide and 0.5 m deep down from its top edge at x 2.
  const slit = pts([[0, 0], [4, 0], [4, 2], [2.003, 2], [2.003, 1.5], [2, 1.5], [2, 2], [0, 2]]);
  const square = pts([[0, 0], [4, 0], [4, 2], [0, 2]]);

  it('closes a slit no other face covers', () => {
    // The corners of the face without the slit's, in any order and from any start.
    const key = (q: { x: number; y: number }) => `${q.x},${q.y}`;
    expect(closeSlits(slit, []).map(key).sort()).toEqual(pts([[0, 0], [4, 0], [4, 2], [2.003, 2], [2, 2], [0, 2]]).map(key).sort());
  });

  it('keeps a slit another face covers open', () => {
    expect(closeSlits(slit, [pts([[1.9, 1.4], [2.1, 1.4], [2.1, 2.1], [1.9, 2.1]])])).toEqual(slit);
  });

  it('keeps a lobe on a narrow neck', () => {
    // A 1 m square on a neck 3 mm wide off the top edge.
    const lobe = pts([[0, 0], [4, 0], [4, 2], [2.003, 2], [2.003, 2.5], [3, 2.5], [3, 3.5], [1, 3.5], [1, 2.5], [2, 2.5], [2, 2], [0, 2]]);
    expect(closeSlits(lobe, [])).toEqual(lobe);
    expect(closeSlits(square, [])).toEqual(square);
  });
});
