// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// roofEdgeAlong, the one line fit for a wall's top under a roof and its foot on one: the face
// whose plan outline holds the point is chosen at every sample, ends and interior alike; where no
// outline holds it, the nearest face within the outline tolerance.

import { describe, expect, it } from 'vitest';
import { roofEdgeAlong, roofProfileAlong, wallTopUnderRoof, type RoofOverLine } from '../fitRoof';

type P = { x: number; y: number };
const rect = (x0: number, y0: number, x1: number, y1: number): P[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const face = (name: string, ring: P[], height: (p: P) => number): RoofOverLine => ({ name, ring, height });
const flat = (h: number) => [{ t: 0, h }, { t: 1, h }];
const SIDE_M = 0.005;

describe('roofEdgeAlong: the face that holds the wall line', () => {
  // A: the eaves face over the wall, rising away from it. B: a lower face past the wall's end,
  // its edge 5 cm beside the wall line, so it is within the outline tolerance just inside the end.
  const A = face('A', rect(0, 0, 4, 3), (p) => 2.5 + 0.5 * p.y);
  const B = face('B', rect(4, 0.05, 8, 3), () => 1);

  it('a wall on the face outline takes that face, not the lower face beside its end', () => {
    expect(roofEdgeAlong({ x: 0, y: 0 }, { x: 4, y: 0 }, [A, B], 'top', flat(0)))
      .toEqual({ profile: flat(2.5), roofNames: ['A'] });
  });

  it('a wall 3 cm outside the face outline takes the same face: the nearest one', () => {
    const fit = roofEdgeAlong({ x: 0, y: -0.03 }, { x: 4, y: -0.03 }, [A, B], 'top', flat(0))!;
    expect(fit.roofNames).toEqual(['A']);
    expect(fit.profile.map((q) => q.t)).toEqual([0, 1]);
    fit.profile.forEach((q) => expect(q.h).toBeCloseTo(2.485, 9));
  });
});

describe('roofEdgeAlong: a step in the roof', () => {
  const A = face('A', rect(0, 0, 4, 3), () => 2.5);

  it('steps mid-wall where the face over the wall changes, even within the outline tolerance of the lower face', () => {
    const C = face('C', rect(4, 0, 8, 3), () => 3);
    const sideT = SIDE_M / 8;
    expect(roofEdgeAlong({ x: 0, y: 0 }, { x: 8, y: 0 }, [A, C], 'top', flat(0))).toEqual({
      profile: [{ t: 0, h: 2.5 }, { t: 0.5, h: 2.5 }, { t: 0.5 + sideT, h: 3 }, { t: 1, h: 3 }],
      roofNames: ['A', 'C'],
    });
  });

  it('does not step at the wall\'s end, where a face past the end only touches it', () => {
    const C = face('C', rect(4, 0, 8, 3), () => 2);
    expect(roofEdgeAlong({ x: 0, y: 0 }, { x: 4, y: 0 }, [A, C], 'top', flat(0)))
      .toEqual({ profile: flat(2.5), roofNames: ['A'] });
  });

  it('keeps the points in order where two steps are closer than the step width', () => {
    // Faces change at x = 2 and x = 2.004: 4 mm apart, under the 5 mm step width. The wall runs
    // across the faces, 1 m in from their edges.
    const D = face('D', rect(2, 0, 2.004, 3), () => 0.5);
    const C = face('C', rect(2.004, 0, 4, 3), () => 3);
    const A2 = face('A', rect(0, 0, 2, 3), () => 2.5);
    const fit = roofEdgeAlong({ x: 0, y: 1 }, { x: 4, y: 1 }, [A2, D, C], 'top', flat(0))!;
    const ts = fit.profile.map((q) => q.t);
    expect(ts).toEqual([...ts].sort((x, y) => x - y));
    expect(new Set(ts).size).toBe(ts.length);
  });
});

describe('roofEdgeAlong: a step between faces at different plan offsets', () => {
  // The wall runs along y = 0 from x = 0 to 4. F lies 3 cm off the wall line (within the outline
  // tolerance) and rises along it; G holds the wall line from x = 2 and is lower. The wall stands
  // on F, then steps down onto G.
  const F = face('F', rect(0, 0.03, 4, 1), (p) => 0.5 + 0.1 * p.x);
  const G = face('G', rect(2, -1, 4, 0.02), () => 0.3);
  const a = { x: 0, y: 0 };
  const b = { x: 4, y: 0 };
  const sideT = SIDE_M / 4;

  it('a bottom follows F up to the step: G, which ends there, is not nearer just before it', () => {
    const fit = roofEdgeAlong(a, b, [F, G], 'bottom', flat(3))!;
    expect(fit.roofNames).toEqual(['F', 'G']);
    expect(fit.profile.map((q) => [q.t, Math.round(q.h * 1000) / 1000]))
      .toEqual([[0, 0.5], [0.5, 0.7], [0.5 + sideT, 0.3], [1, 0.3]]);
  });

  it('a top never takes F where G starts 4 mm past a stored vertical step', () => {
    const G4 = face('G', rect(2.004, -1, 4, 0.02), () => 0.3);
    expect(roofEdgeAlong(a, b, [F, G4], 'top', [{ t: 0, h: 0.5 }, { t: 0.5, h: 0.7 }, { t: 0.5, h: 0.3 }, { t: 1, h: 0.3 }])).toBeNull();
  });

  it('a top never takes F, the face the wall stands on, where G holds the wall line', () => {
    const bottom = [{ t: 0, h: 0.5 }, { t: 0.5, h: 0.7 }, { t: 0.5 + sideT, h: 0.3 }, { t: 1, h: 0.3 }];
    expect(roofEdgeAlong(a, b, [F, G], 'top', bottom)).toBeNull();
  });
});

describe('roofEdgeAlong: a wall that steps up onto a face beside the line', () => {
  // G holds the wall line on its first half at 0.3; F lies 3 cm beside the line all along and is
  // higher. The wall stands on G, then steps up onto F. T is over the wall, 5 cm off the other side.
  const G = face('G', rect(0, -1, 2, 0.02), () => 0.3);
  const F = face('F', rect(0, 0.03, 4, 1), (p) => 0.9 + 0.1 * p.x);
  const T = face('T', rect(0, -2, 4, -0.05), () => 2.5);
  const a = { x: 0, y: 0 };
  const b = { x: 4, y: 0 };

  it('a top never takes F, which the wall stands on past the step', () => {
    const bottom = roofEdgeAlong(a, b, [F, G], 'bottom', flat(3))!.profile;
    expect(roofEdgeAlong(a, b, [F, G], 'top', bottom)).toBeNull();
    const top = roofEdgeAlong(a, b, [F, G, T], 'top', bottom)!;
    expect(top.roofNames).toEqual(['T']);
    expect(top.profile.every((q) => q.h === 2.5)).toBe(true);
  });

  it.each([0.006, 0.01, 0.05])('a typed step %s m wide is a step too', (w) => {
    expect(roofEdgeAlong(a, b, [F, G], 'top', [{ t: 0, h: 0.3 }, { t: 0.5, h: 0.3 }, { t: 0.5 + w / 4, h: 1.1 }, { t: 1, h: 1.3 }])).toBeNull();
  });

  it('a step 4 mm past the roof edge (a roof moved after the fit) is still the step', () => {
    const G2 = face('G', rect(0, -1, 1.996, 0.02), () => 0.3);
    const bottom = [{ t: 0, h: 0.3 }, { t: 0.5, h: 0.3 }, { t: 0.5 + SIDE_M / 4, h: 1.1 }, { t: 1, h: 1.3 }];
    expect(roofEdgeAlong(a, b, [F, G2], 'top', bottom)).toBeNull();
  });
});

describe('roofEdgeAlong: a wall on one face under another beside the line', () => {
  // H holds the wall line and the wall stands on it; D is over the wall, its outline edge a few
  // centimetres beside the line (a dormer cheek under the dormer roof).
  const H = face('H', rect(0, -1, 2, 1), (p) => 1 + 0.4 * p.x);
  const a = { x: 0, y: 0 };
  const b = { x: 2, y: 0 };
  const bottom = [{ t: 0, h: 1 }, { t: 1, h: 1.8 }];

  it.each([0, 0.005, 0.02, 0.05, -0.02])('a top takes the face over the wall with its edge %s m beside the line', (off) => {
    const D = face('D', rect(0, off, 2, 2), () => 2.4);
    expect(roofEdgeAlong(a, b, [H, D], 'top', bottom)).toEqual({ profile: flat(2.4), roofNames: ['D'] });
  });

  it('a top takes the upper face 3 cm off the line where the wall stands on the lower one', () => {
    const F = face('F', rect(0, -1, 4, 0.02), () => 0.5);
    const G = face('G', rect(0, 0.03, 4, 2), () => 2);
    expect(roofEdgeAlong({ x: 0, y: 0 }, { x: 4, y: 0 }, [F, G], 'top', flat(0.5))).toEqual({ profile: flat(2), roofNames: ['G'] });
  });
});

describe('roofEdgeAlong: top and bottom', () => {
  // S: the slope a wall stands on, 0.5 m above the wall's foot along the wall. T: a roof over it.
  const S = face('S', rect(0, 0, 4, 3), (p) => 0.5 * p.y);
  const T = face('T', rect(0, 0, 4, 3), () => 2.5);
  const a = { x: 0, y: 1 };
  const b = { x: 4, y: 1 };

  it('a bottom follows the face it stands on, not a higher face beside its end', () => {
    const beside = face('B', rect(4, 1.05, 8, 3), () => 1.5);
    expect(roofEdgeAlong(a, b, [S, beside], 'bottom', flat(2)))
      .toEqual({ profile: flat(0.5), roofNames: ['S'] });
  });

  it('a top never takes the face the wall stands on', () => {
    expect(roofEdgeAlong(a, b, [S, T], 'top', flat(0.5)))
      .toEqual({ profile: flat(2.5), roofNames: ['T'] });
    expect(roofEdgeAlong(a, b, [S], 'top', flat(0.5))).toBeNull();
  });

  it('a top never takes the sloped face the wall stands on when the bottom is stored to 2 decimals', () => {
    // The wall runs up a 30° slope; its stored bottom is that slope rounded down to 2 decimals.
    const tan = Math.tan(Math.PI / 6);
    const slope = face('S', rect(0, 0, 3, 4), (p) => 0.3 + p.y * tan);
    const over = face('T', rect(0, 0, 3, 4), () => 3);
    const a2 = { x: 1, y: 0.5 };
    const b2 = { x: 1, y: 3.5 };
    const stored = [{ t: 0, h: Math.floor((0.3 + 0.5 * tan) * 100) / 100 }, { t: 1, h: Math.floor((0.3 + 3.5 * tan) * 100) / 100 }];
    expect(roofEdgeAlong(a2, b2, [slope, over], 'top', stored)).toEqual({ profile: flat(3), roofNames: ['T'] });
    expect(roofEdgeAlong(a2, b2, [slope], 'top', stored)).toBeNull();
  });

  it('a top still meets the bottom at a gable end', () => {
    // A gable at 30° from the foot at both ends: its top meets the bottom there.
    const tan = Math.tan(Math.PI / 6);
    const front = face('F', rect(0, 0, 4, 3), (p) => p.y * tan);
    const rear = face('R', rect(0, 3, 4, 6), (p) => (6 - p.y) * tan);
    const fit = roofEdgeAlong({ x: 0, y: 0 }, { x: 0, y: 6 }, [front, rear], 'top', flat(0))!;
    expect(fit.profile.map((q) => [q.t, Math.round(q.h * 1000) / 1000])).toEqual([[0, 0], [0.5, 1.732], [1, 0]]);
  });

  it('a top still meets the bottom at a gable end when a roof edge crosses the wall 1 cm from it', () => {
    // The 35° gable face rises from the wall's foot over the whole wall. A higher face's edge crosses
    // the wall 1 cm in: a breakpoint 1 cm from the end, where the gable is under 5 mm above the
    // bottom at the middle of that span. The top still takes the gable there.
    const gable = face('G', rect(0, 0, 3, 4), (p) => 0.7 * p.y);
    const higher = face('H', rect(0, 0.01, 3, 4), () => 9);
    const fit = roofEdgeAlong({ x: 1, y: 0 }, { x: 1, y: 4 }, [gable, higher], 'top', flat(0))!;
    expect(fit).not.toBeNull();
    expect(fit.profile[0]!.h).toBeCloseTo(0, 9);
    expect(fit.profile[fit.profile.length - 1]!.h).toBeCloseTo(2.8, 9);
  });

  it('a top never takes a face below the bottom', () => {
    expect(roofEdgeAlong(a, b, [S], 'top', flat(1))).toBeNull();
  });

  it('gives no fit for a wall shorter than two step widths', () => {
    expect(roofEdgeAlong({ x: 0, y: 1 }, { x: 2 * SIDE_M - 0.001, y: 1 }, [T], 'top', flat(0))).toBeNull();
  });
});

describe('roofProfileAlong off the roof', () => {
  it('is 0 where no face covers the line and follows the face where one does', () => {
    const half = { ring: [{ x: 0, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }, { x: 2, y: 3, z: 1 }, { x: 0, y: 3, z: 1 }] };
    const profile = roofProfileAlong([half], { x: 0, y: 0 }, { x: 4, y: 0 });
    expect(profile[0]).toEqual({ t: 0, h: 1 });
    expect(profile[profile.length - 1]).toEqual({ t: 1, h: 0 });
    expect(Math.max(...profile.filter((q) => q.t <= 0.5).map((q) => q.h))).toBe(1);
  });

  it('a wall with no roof over it stays at the eaves', () => {
    expect(wallTopUnderRoof([], { x: 0, y: 0 }, { x: 4, y: 0 }, 2.3)).toEqual({ height: 2.3 });
  });
});

describe('wallTopUnderRoof: stored points run in order', () => {
  it('keeps a step on an 8 m wall when its two points round to the same t', () => {
    // The wall runs across the faces, 1 m in from their edges. The step is at t = 0.4996: its far side (0.4996 + 0.000625) rounds to 0.500 as well.
    const x = 0.4996 * 8;
    const faces = [
      { ring: [{ x: 0, y: 0, z: 0 }, { x, y: 0, z: 0 }, { x, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }] },
      { ring: [{ x, y: 0, z: 1 }, { x: 8, y: 0, z: 1 }, { x: 8, y: 3, z: 1 }, { x, y: 3, z: 1 }] },
    ];
    const top = wallTopUnderRoof(faces, { x: 0, y: 1 }, { x: 8, y: 1 }, 2.3).geometry_face!.top_profile;
    const ts = top.map((q) => q.t);
    expect(new Set(ts).size).toBe(ts.length);
    expect(ts).toEqual([...ts].sort((p, q) => p - q));
    expect(top[0]).toEqual({ t: 0, h: 2.3 });
    expect(top[top.length - 1]).toEqual({ t: 1, h: 3.3 });
  });
});
