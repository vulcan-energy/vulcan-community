// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isPointInPolygon2D } from '../pointInPolygon';
import { fitRoof, type FitRoofInput, type P3, type RoofFitFace } from '../fitRoof';
import { roofsDiffer, roofValidKernel, roofWatertight, validateRoof } from '../roofValid';
import { NAMED_ROOFS } from './roofValidCases';
import { plans, runs } from './support/roofPlans';

type P = { x: number; y: number };
const { triangles, areaP, clipFn, clipConvex } = roofValidKernel;
const kinds = (input: FitRoofInput, faces: RoofFitFace[]) => [...new Set(validateRoof(input, faces).map((f) => f.kind))].sort();

describe('the check\'s geometry', () => {
  // Star-shaped polygons on the centimetre, with a corner in the middle of some edges, as a fit's faces have.
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const polygons = Array.from({ length: 2000 }, () => {
    const k = 3 + Math.floor(rnd() * 10);
    const ring = Array.from({ length: k }, (_, i) => {
      const a = ((i + rnd() * 0.8) / k) * 2 * Math.PI;
      const r = 1 + rnd() * 5;
      return { x: Math.round(r * Math.cos(a) * 100) / 100, y: Math.round(r * Math.sin(a) * 100) / 100 };
    });
    return ring.flatMap((p, i) => (i % 3 ? [p] : [p, { x: (p.x + ring[(i + 1) % k].x) / 2, y: (p.y + ring[(i + 1) % k].y) / 2 }]));
  });

  it('cuts a polygon into triangles of the same area', () => {
    for (const ring of polygons) expect(Math.abs(triangles(ring).reduce((s, t) => s + areaP(t), 0) - areaP(ring))).toBeLessThan(1e-9);
  });

  it('clips a polygon by a line into two parts of the same area', () => {
    for (const [i, ring] of polygons.entries()) {
      const fn = (p: P) => Math.cos(i) * p.x + Math.sin(i) * p.y - 0.5;
      expect(Math.abs(areaP(clipFn(ring, fn)) + areaP(clipFn(ring, (p) => -fn(p))) - areaP(ring))).toBeLessThan(1e-9);
    }
  });

  it('clips one convex polygon by another', () => {
    const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
    expect(areaP(clipConvex(square(0, 0, 2), square(1, 1, 2)))).toBeCloseTo(1, 12);
    expect(areaP(clipConvex(square(0, 0, 2), [...square(1, 1, 2)].reverse()))).toBeCloseTo(1, 12);
    expect(clipConvex(square(0, 0, 1), square(2, 2, 1))).toEqual([]);
  });
});

describe('validateRoof on the named roofs', () => {
  it.each(NAMED_ROOFS.map((r) => [`${r.name} (${r.fit}): ${r.why}`, r] as const))('%s', (_, roof) => {
    const faults = validateRoof(roof.input, roof.faces);
    expect([...new Set(faults.map((f) => f.kind))].sort()).toEqual(roof.faults);
    // Each fault says where it is, in the house's plan.
    for (const f of faults) expect(Number.isFinite(f.at.x) && Number.isFinite(f.at.y)).toBe(true);
    if (roof.cracked) expect(roofWatertight(roof.input, roof.faces).cracks).toBeGreaterThan(0);
  });
});

it('a plane fault says whether its face is not flat or off every wall\'s pitch, as the row says it', () => {
  const plane = (name: string) => {
    const roof = NAMED_ROOFS.find((r) => r.name.startsWith(name) && r.faults.includes('plane'))!;
    return validateRoof(roof.input, roof.faces).filter((f) => f.kind === 'plane').map((f) => !!f.bent);
  };
  expect(plane('body with a wing each side')).toContain(true);
  expect(plane('front 60, rear 20')).toEqual([false]);
});

const fitted = (input: FitRoofInput) => { const fit = fitRoof(input); return 'problem' in fit ? null : fit.faces; };

describe('validateRoof, property A', () => {
  it('gives one verdict for one roof at every bearing', () => {
    const turn = <T extends P>(p: T, deg: number): T => {
      const r = (deg * Math.PI) / 180;
      return { ...p, x: p.x * Math.cos(r) - p.y * Math.sin(r), y: p.x * Math.sin(r) + p.y * Math.cos(r) };
    };
    fc.assert(fc.property(plans, ({ input, bearing }) => {
      const faces = fitted(input);
      if (!faces) return true;
      const turned = { ...input, ring: input.ring.map((p) => turn(p, bearing)) };
      const sound = (i: FitRoofInput, f: RoofFitFace[]) => validateRoof(i, f).length === 0;
      return sound(input, faces) === sound(turned, faces.map((f) => ({ ...f, ring: f.ring.map((p) => turn(p, bearing)) })));
    }), runs(1000));
    // 1,000 fits and 2,000 checks: about 18 s on a loaded machine, so the limit is 60 s.
  }, 60_000);
});

describe('validateRoof, property B: corners in line', () => {
  it('gives the same faults however a face ring or a wall is split into corners', () => {
    // A corner a share t along an edge, `off` m to its left in plan (up to 1 cm: the plan's rounding).
    const at = (a: P, b: P, t: number, off: number): P => {
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      return { x: a.x + (b.x - a.x) * t - ((b.y - a.y) / l) * off, y: a.y + (b.y - a.y) * t + ((b.x - a.x) / l) * off };
    };
    const at3 = (a: P3, b: P3, t: number, off: number): P3 => ({ ...at(a, b, t, off), z: a.z + (b.z - a.z) * t });
    fc.assert(fc.property(plans, fc.nat(), fc.nat(), fc.nat(), fc.double({ min: 0.1, max: 0.9, noNaN: true }), fc.double({ min: -0.01, max: 0.01, noNaN: true }),
      ({ input }, fi, j, w, t, off) => {
        const faces = fitted(input);
        if (!faces) return true;
        const want = kinds(input, faces);
        // A corner on one face's edge.
        const f = fi % faces.length;
        const r = faces[f].ring;
        const k = j % r.length;
        const split = faces.map((g, i) => (i !== f ? g : { ...g, ring: [...r.slice(0, k + 1), at3(r[k], r[(k + 1) % r.length], t, off), ...r.slice(k + 1)] }));
        // A wall drawn as two walls of its type and pitch.
        const n = w % input.ring.length;
        const two = <T,>(v: T[]) => [...v.slice(0, n + 1), v[n], ...v.slice(n + 1)];
        const ring = [...input.ring.slice(0, n + 1), at(input.ring[n], input.ring[(n + 1) % input.ring.length], t, off), ...input.ring.slice(n + 1)];
        const walls = { ...input, ring, edges: two(input.edges), ...(input.edgePitch ? { edgePitch: two(input.edgePitch) } : {}) };
        expect(kinds(input, split)).toEqual(want);
        expect(kinds(walls, faces.map((g) => ({ ...g, edge: g.edge > n ? g.edge + 1 : g.edge })))).toEqual(want);
      }), runs(300));
  });
});

describe('validateRoof finds a broken roof', () => {
  // Sound roofs with no crack: the named ones and the fit's roofs of sample plans.
  const closed = (input: FitRoofInput, faces: RoofFitFace[]) => !validateRoof(input, faces).length && roofWatertight(input, faces).cracks === 0;
  const roofs = [
    ...NAMED_ROOFS.filter((r) => !r.faults.length).map((r) => ({ input: r.input, faces: r.faces })),
    ...fc.sample(plans, { numRuns: 60, seed: 20261222 }).flatMap(({ input }) => { const faces = fitted(input); return faces ? [{ input, faces }] : []; }),
  ].filter((r) => closed(r.input, r.faces));
  const centre = (r: P[]) => ({ x: r.reduce((s, p) => s + p.x, 0) / r.length, y: r.reduce((s, p) => s + p.y, 0) / r.length });
  const toward = <T extends P>(p: T, c: P, by: number): T => { const d = Math.hypot(p.x - c.x, p.y - c.y); return { ...p, x: p.x - ((p.x - c.x) / d) * by, y: p.y - ((p.y - c.y) / d) * by }; };
  // A corner of a face inside the house, 5 cm or more from every wall corner: a ridge or valley corner.
  const ridgeCorner = (faces: RoofFitFace[], ring: P[]) => {
    const inner = (q: P) => isPointInPolygon2D(q, ring) && ring.every((c) => Math.hypot(c.x - q.x, c.y - q.y) >= 0.05);
    for (const [i, f] of faces.entries()) { const k = f.ring.findIndex(inner); if (k >= 0) return [i, k] as const; }
    return null;
  };
  const breaks: Record<string, (faces: RoofFitFace[], ring: P[]) => RoofFitFace[] | null> = {
    'a face is missing': (faces) => faces.slice(1),
    'a face drawn 5 cm small': (faces) => faces.map((f, i) => (i ? f : { ...f, ring: f.ring.map((p) => toward(p, centre(f.ring), 0.05)) })),
    'a face moved 5 cm in plan': (faces) => faces.map((f, i) => (i ? f : { ...f, ring: f.ring.map((p) => ({ ...p, x: p.x + 0.05 })) })),
    // 5 cm, or on a slope steeper than 45 degrees the height 5 cm of plan moves: less is the plan's rounding.
    'a ridge corner of one face 5 cm high': (faces, ring) => {
      const at = ridgeCorner(faces, ring);
      const by = 0.05 * Math.max(1, ...faces.map((f) => Math.tan((f.pitch * Math.PI) / 180)));
      return at && faces.map((f, i) => (i !== at[0] ? f : { ...f, ring: f.ring.map((p, k) => (k === at[1] ? { ...p, z: p.z + by } : p)) }));
    },
    'a ridge corner of one face 5 cm aside': (faces, ring) => {
      const at = ridgeCorner(faces, ring);
      return at && faces.map((f, i) => (i !== at[0] ? f : { ...f, ring: f.ring.map((p, k) => (k === at[1] ? toward(p, centre(f.ring), 0.05) : p)) }));
    },
  };

  it('has sound, closed roofs to break', () => expect(roofs.length).toBeGreaterThan(20));
  it.each(Object.entries(breaks))('%s', (_, broken) => {
    let tried = 0;
    for (const { input, faces } of roofs) {
      const b = broken(faces, input.ring);
      if (!b) continue;
      tried += 1;
      // A fault, or a crack the whole roof did not have: cracks are read, not yet faults (`roofWatertight`).
      expect(validateRoof(input, b).length > 0 || roofWatertight(input, b).cracks > 0, `${JSON.stringify(input.ring)}`).toBe(true);
    }
    expect(tried).toBeGreaterThan(10);
  });
});

describe('validateRoof: a slope past its ridge is judged by area and depth', () => {
  const tan = Math.tan((35 * Math.PI) / 180);
  const face = (edge: number, ring: P3[]): RoofFitFace => ({ edge, upper: false, ring, pitch: 35 });
  const kinds = (input: FitRoofInput, faces: RoofFitFace[]) => validateRoof(input, faces).map((f) => f.kind);

  it('draws plan 447 sound at bearings 0, 1, 2, 3 and 45: its 3 cm strip between two zones is a line, not a slope past it', () => {
    // A wing turned 15 degrees at the end of an eaves wall, hipped. The area limit (0.05 m²) read a strip 2 to 4 cm across
    // and 1 to 1.7 m long as past at some bearings (0.06 m² at bearing 2) and not at others.
    const plan = [[-0.64, 8.46], [0, 6.07], [0, 0], [10, 0], [10, 6.6], [4, 6.6], [3.22, 9.5]];
    for (const bearing of [0, 1, 2, 3, 45]) {
      const [c, s] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
      const cm = (v: number) => Math.round(v * 100) / 100;
      const input: FitRoofInput = { ring: plan.map(([x, y]) => ({ x: cm(x! * c - y! * s), y: cm(x! * s + y! * c) })), edges: ['eaves', 'eaves', 'eaves', 'eaves', 'gable', 'eaves', 'eaves'], pitch: 35 };
      const fit = fitRoof(input);
      expect([bearing, 'problem' in fit ? fit.problem : kinds(input, fit.faces)]).toEqual([bearing, []]);
    }
  });

  it('reads a strip 3 cm deep and 2 m long as not past its ridge, and one 7 cm deep as past', () => {
    // A house 2 × 6 m, gable ends: the front slope runs on past the ridge (y = 3) over the back slope. It is more than
    // RAISED_M (0.3 m) above the back slope past y = 3 + 0.3 / (2 tan 35°) = 3.214; it runs on `deep` m more than that.
    // 3 cm × 2 m is 0.06 m², over the old area limit; no 6 cm disc fits in it. 7 cm holds one.
    const reach = 0.3 / (2 * tan);
    const input: FitRoofInput = { ring: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 6 }, { x: 0, y: 6 }], edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 35 };
    const roof = (deep: number) => {
      const y = 3 + reach + deep;
      return [face(0, [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y, z: y * tan }, { x: 0, y, z: y * tan }]),
        face(2, [{ x: 2, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }, { x: 0, y: 3, z: 3 * tan }, { x: 2, y: 3, z: 3 * tan }])];
    };
    expect(kinds(input, roof(0.03))).not.toContain('past');
    expect(kinds(input, roof(0.07))).toContain('past');
  });

  it('reads a slope 0.15 m past its ridge along 0.15 m as not past it, and one 0.3 m past along 0.3 m as past', () => {
    // The same house: the front slope runs on past the ridge along `side` m of it only, `side` m further than the reach.
    // 0.15 × 0.15 m holds a 6 cm disc and is 0.0225 m², under the area limit (0.05 m²): main read it as sound, and so
    // does the check. 0.3 × 0.3 m is 0.09 m².
    const reach = 0.3 / (2 * tan);
    const input: FitRoofInput = { ring: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 6 }, { x: 0, y: 6 }], edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 35 };
    const roof = (side: number) => {
      const y = 3 + reach + side;
      return [face(0, [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 3, z: 3 * tan }, { x: side, y: 3, z: 3 * tan }, { x: side, y, z: y * tan }, { x: 0, y, z: y * tan }]),
        face(2, [{ x: 2, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }, { x: 0, y, z: (6 - y) * tan }, { x: side, y, z: (6 - y) * tan }, { x: side, y: 3, z: 3 * tan }, { x: 2, y: 3, z: 3 * tan }])];
    };
    expect(kinds(input, roof(0.15))).not.toContain('past');
    expect(kinds(input, roof(0.3))).toContain('past');
  });

  it('reads a slope 0.5 m past its ridge as past, however many pieces the wall in front of it is drawn in', () => {
    // The back eaves of a 2 × 6 m house in 40 pieces of 5 cm in line: the zone the check reads is cut at each piece's
    // corner, so no piece of it holds a 6 cm disc. Joined, the 0.5 m over-run does (0.97 m²).
    const reach = 0.3 / (2 * tan);
    const back = Array.from({ length: 40 }, (_, i) => ({ x: 2 - i / 20, y: 6 }));
    const input: FitRoofInput = { ring: [{ x: 0, y: 0 }, { x: 2, y: 0 }, ...back, { x: 0, y: 6 }], edges: ['eaves', 'gable', ...back.map(() => 'eaves' as const), 'gable'], pitch: 35 };
    const y = 3 - reach - 0.5;
    const faces = [face(0, [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 3, z: 3 * tan }, { x: 0, y: 3, z: 3 * tan }]),
      face(2, [{ x: 2, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }, { x: 0, y, z: (6 - y) * tan }, { x: 2, y, z: (6 - y) * tan }])];
    expect(kinds(input, faces)).toContain('past');
  });

  it('reads the front slope run on over 0.7 m of a hip end as past its ridge', () => {
    // Hipped 10 × 6 m, ridge (3, 3) to (7, 3). The front slope runs on to (10, 0.7): a triangle (10, 0), (10, 0.7), (7, 3)
    // over the east hip end.
    const h = 3 * tan;
    const input: FitRoofInput = { ring: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6 }, { x: 0, y: 6 }], edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 35 };
    const faces = [face(0, [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 0.7, z: 0.7 * tan }, { x: 7, y: 3, z: h }, { x: 3, y: 3, z: h }]),
      face(1, [{ x: 10, y: 0, z: 0 }, { x: 10, y: 6, z: 0 }, { x: 7, y: 3, z: h }]),
      face(2, [{ x: 10, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }, { x: 3, y: 3, z: h }, { x: 7, y: 3, z: h }]),
      face(3, [{ x: 0, y: 6, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 3, y: 3, z: h }])];
    expect(kinds(input, faces)).toContain('past');
  });
});

describe('roofWatertight', () => {
  it('reads a hipped roof as closed, and a hole in it as open', () => {
    const roof = NAMED_ROOFS.find((r) => r.name.startsWith('hipped detached'))!;
    expect(roofWatertight(roof.input, roof.faces)).toMatchObject({ open: 0, bent: 0, cracks: 0 });
    const holed = roofWatertight(roof.input, roof.faces.slice(1));
    expect(holed.open).toBeGreaterThan(5);
    expect(kinds(roof.input, roof.faces.slice(1))).toContain('gap');
  });
});

describe('roofsDiffer', () => {
  // A hipped 10 × 6 m roof at 45°, and the same roof cut into other faces or raised.
  const input: FitRoofInput = { ring: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6 }, { x: 0, y: 6 }], edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 45 };
  const fit = fitRoof(input);
  if ('problem' in fit) throw new Error(fit.problem);
  const raised = (by: number) => fit.faces.map((f) => ({ ...f, ring: f.ring.map((q) => ({ ...q, z: q.z + by })) }));

  it('reads two roofs as one where they are apart by up to 0.3 m, the check\'s step, and as two past it', () => {
    // The counterexample to the limit: the same roof 0.29 m and 0.31 m higher over all of its 60 m².
    expect(roofsDiffer(fit.faces, raised(0.29))).toBe(false);
    expect(roofsDiffer(fit.faces, raised(0.31))).toBe(true);
    expect(roofsDiffer(fit.faces, fit.faces)).toBe(false);
  });

  it('reads two roofs as two only where they are apart over more than 0.05 m² of plan', () => {
    // A tent 1 m high at its middle over a 1 m square of the plan: by hand, more than 0.3 m apart over the middle 0.7 m
    // square of it, 0.49 m². A tent over a 0.25 m square: over the middle 0.175 m square, 0.031 m².
    const tent = (side: number): RoofFitFace[] => {
      const [c, h] = [{ x: 5, y: 3 }, side / 2];
      const corners = [{ x: c.x - h, y: c.y - h }, { x: c.x + h, y: c.y - h }, { x: c.x + h, y: c.y + h }, { x: c.x - h, y: c.y + h }];
      const roof = (q: P) => Math.min(q.x, 10 - q.x, q.y, 6 - q.y);
      return corners.map((a, i) => {
        const b = corners[(i + 1) % 4];
        return { edge: 0, upper: false, pitch: 45, ring: [a, b, c].map((q) => ({ ...q, z: roof(q) + (q === c ? 1 : 0) })) };
      });
    };
    // The tent stands on the roof: where they overlap in plan, its height is the one read against the roof.
    expect(roofsDiffer(fit.faces, tent(1))).toBe(true);
    expect(roofsDiffer(fit.faces, tent(0.25))).toBe(false);
  });

  it('reads one roof cut into other faces as one roof', () => {
    // Each face cut into triangles: the same heights over the same plan.
    const halves = fit.faces.flatMap((f) => {
      return triangles(f.ring).map((t) => ({ ...f, ring: t.map((q) => f.ring.find((r) => Math.abs(r.x - q.x) < 1e-9 && Math.abs(r.y - q.y) < 1e-9)!) }));
    });
    expect(halves.length).toBeGreaterThan(fit.faces.length);
    expect(roofsDiffer(fit.faces, halves)).toBe(false);
  });
});
