// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The roof the fit draws of its candidates: one the exact check passes, with level ridges, then the least step, the
// lowest, the fewest faces and stub ridges; a ridge for each gabled part; the same roof from every starting corner.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { facePlane, firstCorner, fitRoof, roofHeightAt, roofSteps, type FitRoofInput, type RoofFitFace } from '../fitRoof';
import { outlineOf } from '../roofLines';
import { outlineRuleBroken } from './support/outlineRule';
import { validateRoof } from '../roofValid';
import { COMMON_ROOFS, NO_VALID_CANDIDATE } from './support/roofFitChoicePlans';
import { plans, runs } from './support/roofPlans';

const faces = (input: FitRoofInput): RoofFitFace[] => {
  const fit = fitRoof(input);
  if ('problem' in fit) throw new Error(fit.problem);
  return fit.faces;
};
const faults = (input: FitRoofInput) => [...new Set(validateRoof(input, faces(input)).map((f) => f.kind))];

/** Each face edge above the eaves across the top of its slope (within 40 degrees): a ridge, or a slope's top at a step. */
const tops = (fs: RoofFitFace[]) => fs.flatMap((f) => {
  const z = facePlane(f.ring);
  const up = { x: z({ x: 1, y: 0 }) - z({ x: 0, y: 0 }), y: z({ x: 0, y: 1 }) - z({ x: 0, y: 0 }) };
  const ccw = Math.sign(f.ring.reduce((s, p, i) => s + p.x * f.ring[(i + 1) % f.ring.length]!.y - f.ring[(i + 1) % f.ring.length]!.x * p.y, 0));
  return f.ring.flatMap((p, i) => {
    const q = f.ring[(i + 1) % f.ring.length]!;
    const l = Math.hypot(q.x - p.x, q.y - p.y);
    const across = (ccw * (up.x * (q.y - p.y) - up.y * (q.x - p.x))) / (l * Math.hypot(up.x, up.y));
    return across > 0.77 && Math.min(p.z, q.z) > 0.05 ? [{ edge: f.edge, fall: Math.abs(q.z - p.z), len: l }] : [];
  });
});

// Plans of the room sweep (`roofRoomSweep.ts`) as the fit reads them: a main part 10 × 6.6 m (8 × 6.6 m for p1 and p2) and
// a part turned from it.
const PITCH = 24.44395478041654;
/** eaves wall centre 45 10,6.6 3,4 0 gabled common full: the owner's plan. */
const OWNER: FitRoofInput = {
  ring: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6.6 }, { x: 7, y: 6.6 }, { x: 4.88, y: 8.72 }, { x: 2.76, y: 6.6 }, { x: 0, y: 6.6 }],
  edges: ['eaves', 'gable', 'eaves', 'eaves', 'gable', 'eaves', 'gable'], pitch: PITCH,
};
/** eaves wall start 45 8,6.6 2,3 0 half-hip common full */
const P1: FitRoofInput = {
  ring: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6.6 }, { x: 6.59, y: 8.01 }, { x: 5.17, y: 6.6 }, { x: 0, y: 6.6 }],
  edges: ['eaves', 'half-hip', 'eaves', 'half-hip', 'eaves', 'half-hip'], pitch: PITCH, halfHipHeight: 1.2,
};
/** gable end start 45 8,6.6 2,3 0 half-hip common full */
const P2: FitRoofInput = {
  ring: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 9.41, y: 1.41 }, { x: 8, y: 2.83 }, { x: 8, y: 6.6 }, { x: 0, y: 6.6 }],
  edges: ['eaves', 'eaves', 'half-hip', 'half-hip', 'eaves', 'half-hip'], pitch: PITCH, halfHipHeight: 1.2,
};
/** eaves wall end -20 10,6.6 3,4 0 gabled common full: the part turned 20 degrees the other way. */
const P3: FitRoofInput = {
  ring: [{ x: -0.26, y: 6.59 }, { x: 0, y: 6.5 }, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6.6 }, { x: 4, y: 6.6 }, { x: 5.03, y: 9.42 }, { x: 1.27, y: 10.79 }],
  edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable', 'eaves'], pitch: PITCH,
};

describe('the fit draws a roof the exact check passes', () => {
  it('gives the owner\'s 45-degree gabled part its own ridge, with valleys into the main roof and no step', () => {
    const fs = faces(OWNER);
    expect(validateRoof(OWNER, fs)).toEqual([]);
    expect(roofSteps(fs)).toEqual([]);
    // The part's two slopes, from its eaves wall (3) and the side slope named for its gable wall (4), meet at a level ridge.
    const ridge = tops(fs).filter((t) => t.edge === 3 || t.edge === 4);
    expect(ridge.length).toBe(2);
    for (const t of ridge) expect(t.fall).toBeLessThan(0.01);
  });

  it.each([['p1', P1], ['p2', P2], ['p3', P3]] as const)('draws %s sound, with level ridges', (_, input) => {
    const fs = faces(input);
    expect(validateRoof(input, fs)).toEqual([]);
    for (const t of tops(fs)) expect(t.fall).toBeLessThan(0.05);
  });

  it('draws the common roofs sound', () => {
    for (const { name, input } of COMMON_ROOFS) expect([name, faults(input)]).toEqual([name, []]);
  });

  it('draws sound roofs on 92 of the 95 plans where no candidate passed before the gabled part\'s roof', () => {
    // Three are the hipped part turned -20 degrees at a 45-degree loft pitch: eaves inside the house.
    const inside = ['gable end end -20 10,6.6 3,4 0 hipped loft 45', 'gable end end -20 10,6.6 3,4 23 hipped loft 45', 'eaves wall end -20 10,6.6 3,4 0 hipped loft 45'];
    for (const { name, input } of NO_VALID_CANDIDATE) expect([name, faults(input)]).toEqual([name, inside.includes(name) ? ['inside'] : []]);
  });
});

describe('the fit, from any corner', () => {
  // Fitted from each corner the outline can start at, the roof has the same faces, each on the same wall's slope: the
  // corners to the plan's rounding (5 mm).
  it('reads an L from one corner whichever corner its list starts at, its lengths and turns rounded once', () => {
    // Walls near 3 m and 6 m apart by up to 9 cm: compared pairwise within 5 cm, the order was not transitive, and the
    // corner read depended on where the list started.
    const plans: Array<[number[][], string]> = [
      [[[0, 0], [6.014, 0], [6.014, 2.961], [3.011, 2.961], [3.011, 6.017], [0, 6.017]], 'gable,eaves,gable,eaves,eaves,eaves'],
      [[[0, 0], [6.029, 0], [6.029, 3.039], [3.002, 3.039], [3.002, 6.11], [0, 6.11]], 'gable,eaves,gable,eaves,eaves,gable'],
      [[[0, 0], [6.044, 0], [6.044, 3.003], [3.032, 3.003], [3.032, 6.071], [0, 6.071]], 'gable,eaves,gable,eaves,eaves,eaves'],
      [[[0, 0], [6.093, 0], [6.093, 2.988], [3.028, 2.988], [3.028, 6.046], [0, 6.046]], 'gable,eaves,gable,eaves,eaves,eaves'],
    ];
    for (const [pts, types] of plans) {
      const ring = pts.map(([x, y]) => ({ x: x!, y: y! }));
      const edges = types.split(',') as FitRoofInput['edges'];
      const n = ring.length;
      const corners = ring.map((_, s) => {
        const r = <T,>(a: readonly T[]) => a.map((_, k) => a[(k + s) % n]!);
        return (firstCorner({ ring: r(ring), edges: r(edges), pitch: 35 }) + s) % n;
      });
      expect(new Set(corners).size).toBe(1);
    }
  });

  it('draws the same faces from every starting corner of one outline', () => {
    type Face = { edge: number; upper: boolean; ring: Array<{ x: number; y: number; z: number }> };
    const from = (input: FitRoofInput, s: number): Face[] | string => {
      const n = input.ring.length;
      const r = <T>(a: T[]) => a.map((_, k) => a[(k + s) % n]!);
      const fit = fitRoof({ ...input, ring: r(input.ring), edges: r(input.edges), ...(input.edgePitch ? { edgePitch: r(input.edgePitch) } : {}) });
      return 'problem' in fit ? fit.problem : fit.faces.map((f) => ({ edge: (f.edge + s) % n, upper: f.upper, ring: f.ring }));
    };
    const near = (a: Face['ring'], b: Face['ring']) => a.every((p) => b.some((q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 0.005));
    const same = (a: Face[] | string, b: Face[] | string) => {
      if (typeof a === 'string' || typeof b === 'string') return a === b;
      const left = [...b];
      return a.length === b.length && a.every((f) => {
        const i = left.findIndex((g) => g.edge === f.edge && g.upper === f.upper && near(f.ring, g.ring) && near(g.ring, f.ring));
        return i >= 0 && left.splice(i, 1).length === 1;
      });
    };
    fc.assert(fc.property(plans, fc.nat(), ({ input }, k) => same(from(input, 0), from(input, 1 + (k % (input.ring.length - 1))))), runs(200));
  });

  it('the junction the fit gives, asked for, draws the same roof, whatever corner the list starts at', () => {
    const rotated = (input: FitRoofInput, s: number) => {
      const r = <T>(a: T[]) => a.map((_, k) => a[(k + s) % a.length]!);
      return { ...input, ring: r(input.ring), edges: r(input.edges), ...(input.edgePitch ? { edgePitch: r(input.edgePitch) } : {}) };
    };
    fc.assert(fc.property(plans, fc.nat(), fc.nat(), ({ input }, k, j) => {
      const at = rotated(input, k % input.ring.length);
      const fit = fitRoof(at);
      if ('problem' in fit) return true;
      const asked = fitRoof({ ...at, junction: j % fit.junctions });
      if ('problem' in asked) return true;
      const again = fitRoof({ ...at, junction: asked.junction });
      return !('problem' in again) && again.junction === asked.junction && JSON.stringify(again.faces) === JSON.stringify(asked.faces);
    }), runs(100));
  });
});

describe('a gabled part\'s side slope', () => {
  it('is not drawn on a main part whose rear wall runs on past the corner where a part turns from its gable wall', () => {
    // A lean-to house, its gable wall East ending at a part turned 45 degrees: a side slope there would put the part's
    // slope over half the main roof.
    const input: FitRoofInput = {
      ring: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 3.6 }, { x: 9.41, y: 5.01 }, { x: 7.29, y: 7.14 }, { x: 6.76, y: 6.6 }, { x: 0, y: 6.6 }],
      edges: ['eaves', 'gable', 'eaves', 'gable', 'gable', 'gable', 'gable'], pitch: 45,
    };
    expect(faces(input).filter((f) => f.edge === 1)).toEqual([]);
  });
});

describe('the fit, at any bearing', () => {
  // The plan turned and rounded to the centimetre, as a plan drawn at that bearing is stored.
  const turned = (plan: Array<[number, number]>, edges: FitRoofInput['edges'], bearing: number): FitRoofInput => {
    const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
    const cm = (v: number) => Math.round(v * 100) / 100;
    return { ring: plan.map(([x, y]) => ({ x: cm(x * c - y * s), y: cm(x * s + y * c) })), edges, pitch: 35 };
  };

  it('reads a wing as in a part to the part\'s walls, not to a short wall\'s line, which the rounding turns', () => {
    // A bay on the front wall: the 1.55 m wall beside it, rounded at 201 degrees, has a line 2 cm off the far corner.
    const plan: Array<[number, number]> = [[0, 0], [1.55, 0], [2.05, -0.65], [4.95, -0.65], [5.45, 0], [8.8, 0], [8.8, 7.85], [0, 7.85]];
    const edges: FitRoofInput['edges'] = ['eaves', 'eaves', 'eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves'];
    expect(faults(turned(plan, edges, 201))).toEqual(faults(turned(plan, edges, 0)));
  });

  it('draws a bay on a rear wall the same at each bearing and after a 1 mm move: its faces, heights and step wall', () => {
    // A house with a bay on its gabled rear wall, the bay's slope leaning on the house: the rear walls each side of the bay
    // are in line, but for the plan's rounding. The bay's slope was drawn over the house, 1 m too high, at 80 bearings
    // (1 degree is one), or after a 1 mm move of one rear wall; its step wall was lost at 8 more (39 degrees is one).
    const plan: Array<[number, number]> = [[0, 0], [8, 0], [8, 5], [3, 5], [3, 7], [1, 7], [1, 5], [0, 5]];
    const edges: FitRoofInput['edges'] = ['gable', 'eaves', 'gable', 'gable', 'eaves', 'gable', 'gable', 'gable'];
    const at = (input: FitRoofInput, bearing: number) => {
      const fs = faces({ ...input, pitch: 30 });
      const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
      const heights: number[] = [];
      for (let x = 0.125; x < 8; x += 0.25) for (let y = 0.125; y < 7; y += 0.25) heights.push(roofHeightAt(fs, { x: x * c - y * s, y: x * s + y * c }));
      const steps = roofSteps(fs);
      const stepArea = steps.reduce((sum, t) => sum + Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y) * ((t.top[0]!.h + t.top.at(-1)!.h - t.bottom[0]!.h - t.bottom.at(-1)!.h) / 2), 0);
      return { faces: fs.length, heights, steps: steps.length, stepArea };
    };
    const moved = (k: number, by: number) => turned(plan.map(([x, y], i) => [x, i === k || i === k + 1 ? y + by : y]), edges, 0);
    const want = at(turned(plan, edges, 0), 0);
    expect([want.faces, want.steps, +want.stepArea.toFixed(1)]).toEqual([2, 1, 4.6]);
    for (const [name, got] of [['1 degree', at(turned(plan, edges, 1), 1)], ['39 degrees', at(turned(plan, edges, 39), 39)],
      ['the east rear wall 1 mm in', at(moved(2, -0.001), 0)], ['the west rear wall 1 mm out', at(moved(6, 0.001), 0)]] as const) {
      expect([name, got.faces, got.steps]).toEqual([name, want.faces, want.steps]);
      expect([name, Math.abs(got.stepArea - want.stepArea) < 0.05]).toEqual([name, true]);
      expect([name, Math.max(...got.heights.map((h, i) => Math.abs(h - want.heights[i]!))) < 0.02]).toEqual([name, true]);
    }
  });

  // Two houses with a bay on the front wall; walls each side of the bay are in line, whatever their type.
  const bays: Record<string, FitRoofInput> = {
    '62': {
      ring: [[0, 0], [1.5, 0], [2.05, -0.85], [3.85, -0.85], [4.4, 0], [10.4, 0], [10.4, 7.2], [0, 7.2]].map(([x, y]) => ({ x: x!, y: y! })),
      edges: ['eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves', 'gable'],
      edgePitch: [45, undefined, undefined, undefined, undefined, undefined, 45, undefined],
      pitch: 35,
    },
    '123': {
      ring: [[0, 0], [1.4, 0], [2.1, -0.9], [3, -0.9], [3.7, 0], [11.65, 0], [11.65, 6.75], [0, 6.75]].map(([x, y]) => ({ x: x!, y: y! })),
      edges: ['gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'gable', 'eaves'],
      pitch: 40,
    },
  };
  // The worst height difference (m) between two roofs over the plan, the second read at the bearing it is turned to.
  const worst = (a: FitRoofInput, b: FitRoofInput, bearing: number) => {
    const [fa, fb] = [faces(a), faces(b)];
    const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
    let most = 0;
    for (let x = 0.125; x < 12; x += 0.25) {
      for (let y = -0.875; y < 7.2; y += 0.25) {
        const [ha, hb] = [roofHeightAt(fa, { x, y }), roofHeightAt(fb, { x: x * c - y * s, y: x * s + y * c })];
        if (ha > 0 && hb > 0) most = Math.max(most, Math.abs(ha - hb));
      }
    }
    return most;
  };

  it('draws a gable wall 1.5 cm off the line of the wall in line with it as the same roof as in line', () => {
    // The bay's west corner 1.5 cm forward of the front wall: the gable wall beside it was kept off the line, and the roof
    // was 1.15 m off. Walls in line are one line, whatever their type.
    const off = { ...bays['123']!, ring: bays['123']!.ring.map((p, k) => (k === 1 ? { x: p.x, y: -0.015 } : p)) };
    expect(faces(off).length).toBe(faces(bays['123']!).length);
    expect(worst(bays['123']!, off, 0)).toBeLessThan(0.02);
  });

  it('cuts the house along the outline\'s wall lines: walls each side of a 3 cm jog are two lines to the cut too', () => {
    // A front wall with a 3 cm jog 3 m along and a rear wall with a 9 cm jog: the outline gives each wall its own line.
    // The cut had its own read of walls in line, joined two of them, and left a face off its plane and a gap.
    const ring = [[0, 0], [3, 0], [3, 0.03], [13, 0.03], [13, 8.8], [2.75, 8.8], [2.75, 8.89], [0, 8.89]].map(([x, y]) => ({ x: x!, y: y! }));
    expect(faults({ ring, edges: ['eaves', 'eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves', 'gable'], pitch: 40 })).toEqual([]);
  });

  it('gives a plane only to eaves walls on one wall line, so no strip between two lines is bare', () => {
    // Front eaves in three pieces between two bays: the first two in line, the third 3 cm proud (not in line with both).
    // The third once shared the second's plane, whose line ran 1 cm outside the second's corner, and 0.01 m² was bare.
    const ring = [[0, 0], [6, 0], [6, -1], [8, -1], [8, 0], [10, 0], [10, -1], [12, -1], [12, 0.03], [14, 0.03], [14, 8], [0, 8]].map(([x, y]) => ({ x: x!, y: y! }));
    const edges: FitRoofInput['edges'] = ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'gable', 'eaves', 'gable'];
    const fs = faces({ ring, edges, pitch: 35, edgePitch: [45] });
    const area = (r: Array<{ x: number; y: number }>) => Math.abs(r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0)) / 2;
    expect(area(ring) - fs.reduce((s, f) => s + area(f.ring), 0)).toBeLessThan(0.001);
  });

  // Front eaves in three pieces between two bays, the third `proud` m forward of the first two.
  const bays2 = (proud: number, bearing: number, edgePitch?: number[]): FitRoofInput => {
    const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
    const mm = (v: number) => Math.round(v * 1000) / 1000;
    const plan = [[0, 0], [6, 0], [6, -1], [8, -1], [8, 0], [10, 0], [10, -1], [12, -1], [12, proud], [14, proud], [14, 8], [0, 8]];
    return {
      ring: plan.map(([x, y]) => ({ x: mm(x! * c - y! * s), y: mm(x! * s + y! * c) })),
      edges: ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'gable', 'eaves', 'gable'],
      pitch: 35,
      ...(edgePitch ? { edgePitch } : {}),
    };
  };

  it('puts the walls on the same lines at every bearing, so the roof and its verdict are the same', () => {
    // The third piece 3 cm proud is in line with the first, but not with the first and second together. Which wall line it
    // joined turned on which piece the rounding made a millimetre longer: at 62 degrees the roof had faults.
    for (const edgePitch of [undefined, [45]]) {
      const at = (bearing: number) => {
        const input = bays2(0.03, bearing, edgePitch);
        return { lines: lines(input), faces: faces(input).length, faults: faults(input) };
      };
      const want = at(0);
      expect(want.faults).toEqual([]);
      for (const bearing of [62, 200]) expect([bearing, at(bearing)]).toEqual([bearing, want]);
    }
  });

  /** For each wall in the outline, in the drawn order, the walls on its line (the number a line is given does not matter). */
  const lines = (input: FitRoofInput) => {
    const { lineOf, kept } = outlineOf(input)!;
    return kept.map((_, j) => j).sort((i, j) => kept[i]! - kept[j]!).map((j) => kept.filter((_, i) => lineOf[i] === lineOf[j]).sort((x, y) => x - y));
  };
  const atBearing = (plan: number[][], bearing: number, round = (v: number) => Math.round(v * 1000) / 1000): FitRoofInput => {
    const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
    return { ring: plan.map(([x, y]) => ({ x: round(x! * c - y! * s), y: round(x! * s + y! * c) })), edges: plan.map(() => 'eaves'), pitch: 35 };
  };

  it('keeps the outline rule, and puts each side\'s pieces on one line, at every bearing and in both windings', () => {
    // A rectangle with each side in pieces up to `off` m from the side's line, at a random bearing, to the millimetre.
    // Pieces within 8 mm of their side are in line with each other at any rounding, so each side's pieces are one line at
    // every bearing.
    const plan = (w: number, h: number, cuts: number[][], offs: number[][]) => {
      const corners = [[0, 0], [w, 0], [w, h], [0, h]];
      return corners.flatMap(([x0, y0], side) => {
        const [x1, y1] = corners[(side + 1) % 4]!;
        const [nx, ny] = [-(y1! - y0!) / Math.hypot(x1! - x0!, y1! - y0!), (x1! - x0!) / Math.hypot(x1! - x0!, y1! - y0!)];
        const at = [0, ...cuts[side]!.slice().sort(), 1];
        return at.slice(0, -1).flatMap((t, i) => [t, at[i + 1]!].map((u) => [x0! + u * (x1! - x0!) + offs[side]![i]! * nx, y0! + u * (y1! - y0!) + offs[side]![i]! * ny]));
      });
    };
    const side = (off: number) => fc.tuple(fc.array(fc.double({ min: 0.15, max: 0.85, noNaN: true }), { maxLength: 2 }), fc.array(fc.double({ min: -off, max: off, noNaN: true }), { minLength: 3, maxLength: 3 }));
    for (const off of [0.008, 0.015]) {
      fc.assert(fc.property(fc.double({ min: 4, max: 14, noNaN: true }), fc.double({ min: 4, max: 10, noNaN: true }), fc.array(side(off), { minLength: 4, maxLength: 4 }), fc.integer({ min: 0, max: 359 }), (w, h, sides, bearing) => {
        const points = plan(w, h, sides.map(([c]) => c), sides.map(([, o]) => o));
        for (const ring of [points, [...points].reverse()]) {
          const input = atBearing(ring, bearing);
          const n = input.ring.length;
          const outline = outlineOf(input)!;
          expect(outlineRuleBroken(input.ring, outline)).toEqual([]);
          // The sides' pieces (longer than 5 cm) are one line each, whatever the bearing and winding.
          const long = (k: number) => Math.hypot(points[(k + 1) % n]![0]! - points[k]![0]!, points[(k + 1) % n]![1]! - points[k]![1]!) > 0.05;
          const asDrawn = (k: number) => (ring === points ? k : (2 * n - 2 - k) % n);
          if (off < 0.01) {
            const groups = lines(input).map((g) => g.map(asDrawn).filter(long).sort((x, y) => x - y)).filter((g) => g.length);
            const want = lines(atBearing(points, 0)).map((g) => g.filter(long)).filter((g) => g.length);
            expect(new Set(groups.map(String))).toEqual(new Set(want.map(String)));
            expect(new Set(want.map(String)).size).toBe(4);
          }
        }
      }), { seed: 7, numRuns: 150 });
    }
  });

  it('groups a front of 4, 4 and 1 m pieces the same at every bearing: the two of them in line', () => {
    // Pieces 1.8 cm, 0 and 1 cm back: the 4 m piece at 0 and the 1 m piece are one line. Which two joined turned on which
    // 4 m piece came first in the frame, even at exact quarter turns.
    const plan = [[0, 0], [4, 0], [4, 1], [6, 1], [6, 0.018], [10, 0.018], [10, 1], [12, 1], [12, -0.01], [13, -0.01], [13, 8], [0, 8]];
    const wrong: number[] = [];
    for (let bearing = 0; bearing < 360; bearing++) if (!lines(atBearing(plan, bearing))[0]!.includes(8)) wrong.push(bearing);
    for (const bearing of [90, 180, 270]) if (!lines(atBearing(plan, bearing, (v) => v))[0]!.includes(8)) wrong.push(bearing);
    expect(wrong).toEqual([]);
  });

  it.each([
    // A west wall in three pieces within 1.4 cm of one line: the 33 cm piece was left a line of its own, and no slope covered it.
    ['west side in three pieces', [[0, 0], [6.061, 0], [6.061, 5.153], [5.103, 5.147], [5.084, 5.173], [0, 5.153], [0.014, 0.426], [-0.008, 0.098]], 0],
    // A west side in four pieces, a front in two: at 40 degrees the rounding joined the west pieces otherwise, and the check found a gap.
    ['west side in four pieces', [[0, 0], [5.416, -0.021], [11.418, 0], [11.41, 0.519], [11.418, 5.388], [8.649, 5.381], [6.12, 5.411], [0, 5.388], [-0.015, 4.124], [0.015, 1.984], [-0.014, 0.779]], 3],
  ])('draws a sound roof on a %s at every bearing', (_, plan, west) => {
    const wrong: string[] = [];
    for (let bearing = 0; bearing < 360; bearing += 10) {
      const input = atBearing(plan as number[][], bearing);
      if (!lines(input).some((g) => g.length >= west)) wrong.push(`${bearing}: lines`);
      const fit = fitRoof(input);
      const found = 'problem' in fit ? [fit.problem] : validateRoof(input, fit.faces).map((f) => f.kind);
      if (found.length) wrong.push(`${bearing}: ${found.join(', ')}`);
    }
    expect(wrong).toEqual([]);
  });

  it('draws a roof the check passes on walls 2 to 2.5 cm out of line, at each bearing', () => {
    // The band where the rounding puts walls on either side of `ON_LINE_M`: a wall in line at one bearing is not at the next.
    // Eaves walls each side of a bay stepped `d`, and front eaves in three pieces, the third `d` proud; plans stored to the centimetre.
    const wrong: string[] = [];
    for (const d of [0.02, 0.0225, 0.025]) {
      const shapes = {
        bay: [[0, 0], [9, 0], [9, 5], [6, 5], [6, 8], [3, 8], [3, 5 - d], [1, 5 - d], [1, 5 - 2 * d], [0, 5 - 2 * d]],
        'three pieces': [[0, 0], [6, 0], [6, -1], [8, -1], [8, 0], [10, 0], [10, -1], [12, -1], [12, d], [14, d], [14, 8], [0, 8]],
      };
      for (const [name, plan] of Object.entries(shapes)) {
        for (const edgePitch of [undefined, [45]]) {
          for (let bearing = 0; bearing < 360; bearing += 30) {
            const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
            const cm = (v: number) => Math.round(v * 100) / 100;
            const input: FitRoofInput = {
              ring: plan.map(([x, y]) => ({ x: cm(1.23 + x! * c - y! * s), y: cm(-2.34 + x! * s + y! * c) })),
              edges: plan.map(() => 'eaves'),
              pitch: 35,
              ...(edgePitch ? { edgePitch } : {}),
            };
            const found = faults(input);
            if (found.length) wrong.push(`${name}, ${d} m, ${edgePitch ? '45° front, ' : ''}${bearing}°: ${found.join(', ')}`);
          }
        }
      }
    }
    expect(wrong.slice(0, 6)).toEqual([]);
  });

  it.each(['62', '123'])('draws the bay plan the same at %s degrees as at 0', (bearing) => {
    // At these bearings the rounding put the walls beside the bay a centimetre off their line, and the roof was over 0.6 m off.
    const input = bays[bearing]!;
    const [c, s] = [Math.cos((Number(bearing) * Math.PI) / 180), Math.sin((Number(bearing) * Math.PI) / 180)];
    const cm = (v: number) => Math.round(v * 100) / 100;
    const at = { ...input, ring: input.ring.map(({ x, y }) => ({ x: cm(x * c - y * s), y: cm(x * s + y * c) })) };
    expect(faces(at).length).toBe(faces(input).length);
    expect(worst(input, at, Number(bearing))).toBeLessThan(0.02);
  });

  /** The plan turned `bearing` degrees about the origin and stored to the centimetre. */
  const storedAt = (input: FitRoofInput, bearing: number): FitRoofInput => {
    const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
    const cm = (v: number) => Math.round(v * 100) / 100;
    return { ...input, ring: input.ring.map(({ x, y }) => ({ x: cm(x * c - y * s), y: cm(x * s + y * c) })) };
  };
  /**
   * The bearings, of `bearings`, that draw another roof than bearing 0: the plan is turned about the origin and stored to the
   * centimetre. Another roof has other faults, or another height at a point of the plan. The points are on a 25 cm grid, 3 cm
   * in from the walls and off the steps. Heights are the same within 5 cm, plus what 2 cm of rounding adds on the slope. The
   * turned roof is read at the highest of five points 1 mm apart, so a point on a hairline between two faces reads the roof.
   */
  const unsteady = (input: FitRoofInput, bearings: number[]) => {
    const ring = input.ring;
    const offWall = (p: { x: number; y: number }) => ring.every((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2)));
      return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y)) > 0.03;
    });
    const at0 = faces(storedAt(input, 0));
    const grid: Array<{ x: number; y: number }> = [];
    const [xs, ys] = [ring.map((p) => p.x), ring.map((p) => p.y)];
    for (let x = Math.min(...xs) + 0.1237; x < Math.max(...xs); x += 0.25) {
      for (let y = Math.min(...ys) + 0.1171; y < Math.max(...ys); y += 0.25) {
        const near = [[0.03, 0], [-0.03, 0], [0, 0.03], [0, -0.03]].map(([dx, dy]) => roofHeightAt(at0, { x: x + dx!, y: y + dy! }));
        if (roofHeightAt(at0, { x, y }) > 0 && offWall({ x, y }) && Math.max(...near) - Math.min(...near) < 0.1) grid.push({ x, y });
      }
    }
    const tolerance = 0.05 + 0.02 * Math.tan((input.pitch * Math.PI) / 180);
    const want = faults(storedAt(input, 0));
    return bearings.flatMap((bearing) => {
      const turned = storedAt(input, bearing);
      const fs = faces(turned);
      const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
      const at = (p: { x: number; y: number }) => Math.max(...[[0, 0], [0.001, 0], [-0.001, 0], [0, 0.001], [0, -0.001]]
        .map(([dx, dy]) => roofHeightAt(fs, { x: p.x * c - p.y * s + dx!, y: p.x * s + p.y * c + dy! })));
      const off = Math.max(...grid.map((p) => Math.abs(at(p) - roofHeightAt(at0, p))));
      const got = faults(turned);
      return String(got) !== String(want) || off > tolerance ? [`${bearing}: ${got.join('+') || 'sound'}, ${off.toFixed(2)} m off`] : [];
    });
  };
  const everyBearing = Array.from({ length: 360 }, (_, bearing) => bearing);
  /** Every bearing in three tests: together they take over 10 s. */
  const THIRDS = [0, 120, 240];
  const thirdFrom = (from: number) => everyBearing.slice(from, from + 120);

  it.each(THIRDS)('joins two wings along their shared stretch however the rounding turns the shorter edge, from %s degrees', (from) => {
    // A part turned 30 degrees from the eaves wall: at 4 degrees the rounding turns its 2.3 m junction edge 0.2 degrees, 3 cm
    // off the far end of the main wing's 8 m edge. Read there, the wings had no junction and the roof drew a step.
    const input: FitRoofInput = {
      ring: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 5 }, { x: 5.75, y: 8.9 }, { x: 4.02, y: 7.9 }, { x: 5.69, y: 5 }, { x: 0, y: 5 }],
      edges: ['eaves', 'half-hip', 'eaves', 'half-hip', 'gable', 'eaves', 'half-hip'], pitch: 35, halfHipHeight: 1.2,
    };
    expect(faults(input)).toEqual([]);
    expect(unsteady(input, thirdFrom(from))).toEqual([]);
  });

  it.each([
    ['gabled', ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable']],
    ['hipped', ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves']],
    ['half-hipped', ['eaves', 'half-hip', 'eaves', 'half-hip', 'eaves', 'eaves', 'half-hip']],
  ] as const)('draws a %s part turned 1 to 30 degrees from the eaves wall the same at every seventh degree', (_, edges) => {
    // The 4.5 × 2 m part at the start of the 8 m eaves wall, turned `turn` degrees: at 2 to 4 of these bearings the
    // junction was missed and the roof drew a step.
    const parts: Array<[number, Array<[number, number]>]> = [
      [1, [[7.92, 9.5], [5.92, 9.46], [6, 5]]],
      [2, [[7.84, 9.5], [5.84, 9.43], [6, 5]]],
      [3, [[7.76, 9.49], [5.77, 9.39], [6, 5]]],
      [4, [[7.69, 9.49], [5.69, 9.35], [6, 5]]],
      [5, [[7.61, 9.48], [5.62, 9.31], [5.99, 5]]],
      [10, [[7.22, 9.43], [5.25, 9.08], [5.97, 5]]],
      [15, [[6.84, 9.35], [4.9, 8.83], [5.93, 5]]],
      [20, [[6.46, 9.23], [4.58, 8.54], [5.87, 5]]],
      [30, [[5.75, 8.9], [4.02, 7.9], [5.69, 5]]],
    ];
    const bearings = everyBearing.filter((bearing) => bearing % 7 === 0);
    const wrong = parts.flatMap(([turn, part]) => {
      const ring = ([[0, 0], [8, 0], [8, 5], ...part, [0, 5]] as Array<[number, number]>).map(([x, y]) => ({ x, y }));
      const input: FitRoofInput = { ring, edges: [...edges], pitch: 35, ...(edges[1] === 'half-hip' ? { halfHipHeight: 1.2 } : {}) };
      return [...faults(input), ...unsteady(input, bearings)].map((w) => `${turn}°: ${w}`);
    });
    expect(wrong).toEqual([]);
  });

  // A lean-to part turned 20 degrees, its far wall ending 13 cm past the main gable wall: the corner between them has no
  // eaves. Under the lean-to's slope its 5 to 10 cm foot drains to a gable corner, and the roof had a gap at 4 to 300
  // bearings. Under the main slope it drains to the main eaves.
  it.each(([
    ['8 m', {
      ring: [{ x: -0.13, y: 4.99 }, { x: 0, y: 4.94 }, { x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 5 }, { x: 2, y: 5 }, { x: 3.54, y: 9.23 }, { x: 1.66, y: 9.91 }],
      edges: ['gable', 'gable', 'eaves', 'gable', 'gable', 'eaves', 'gable', 'gable'], pitch: 35,
    }],
    ['10 m', {
      ring: [{ x: -3.05, y: 10.42 }, { x: -2.81, y: 5.97 }, { x: -2.54, y: 5.98 }, { x: 0, y: 0 }, { x: 9.21, y: 3.91 }, { x: 6.63, y: 9.98 }, { x: 1.1, y: 7.64 }, { x: 0.95, y: 10.63 }],
      edges: ['gable', 'gable', 'gable', 'eaves', 'gable', 'gable', 'eaves', 'gable'], pitch: 35,
    }],
  ] as Array<[string, FitRoofInput]>).flatMap(([name, input]) => THIRDS.map((from) => [name, from, input] as const)))('draws the corner a lean-to leaves past the gable wall of a main part %s long under the main roof, at every bearing from %s degrees', (_, from, input) => {
    expect(faults(input)).toEqual([]);
    expect(unsteady(input, thirdFrom(from))).toEqual([]);
  });
});

describe('roofSteps', () => {
  it('reads two faces whose edges are 5 mm apart, within the plan\'s rounding to the centimetre, as meeting at a step', () => {
    // A slope 2 to 3 m high up to y = 2, and one 1 m high at y = 2.005 down to the eaves. Edges within the plan's rounding
    // (`ON_LINE_M`) of one line are on it.
    const high = [{ x: 0, y: 0, z: 2 }, { x: 4, y: 0, z: 2 }, { x: 4, y: 2, z: 3 }, { x: 0, y: 2, z: 3 }];
    const low = [{ x: 0, y: 2.005, z: 1 }, { x: 4, y: 2.005, z: 1 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }];
    const steps = roofSteps([{ ring: high }, { ring: low }]);
    expect(steps.length).toBe(1);
    expect(Math.hypot(steps[0]!.b.x - steps[0]!.a.x, steps[0]!.b.y - steps[0]!.a.y)).toBeCloseTo(4, 2);
    expect([steps[0]!.top[0]!.h, steps[0]!.bottom[0]!.h].map((h) => +h.toFixed(2))).toEqual([3, 1]);
  });
});
