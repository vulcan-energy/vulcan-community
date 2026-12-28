// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { interpolateProfileHeight, profileInOrder, wallFaceBreakpoints, wallFaceProblem, wallFootFromExportedBaseHeight, type ProfilePoint } from '../profileLineFace';
import { deriveWallEdgeFromRoofs, isRoofSnapshotStale, wallLeavesRoofsAtM } from '../wallEdgeFromRoofs';
import { getAreaBasedElementExportGeometry, getElementGrossArea } from '../elementArea';
import { getUnheatedPitchedRoofCeilingElevationM } from '../unheatedPitchedRoofCeiling';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { withEffectiveStoreyHeights } from '../zoneDerivation';

const flat = (h: number): ProfilePoint[] => [{ t: 0, h }, { t: 1, h }];

describe('wallFaceProblem', () => {
  it('names the range where a custom top dips below a roof-sloped bottom', () => {
    const w = 2.3;
    const top = [{ t: 0, h: 2.9 }, { t: 0.8 / w, h: 1.0 }, { t: 2.0 / w, h: 1.2 }, { t: 1, h: 2.9 }];
    const bottom = [{ t: 0, h: 0.9 }, { t: 1, h: 2.0 }];
    expect(wallFaceProblem(top, bottom, w)).toBe('Top must be above bottom (from 0.80 m to 2.00 m). Raise the top or lower the bottom there.');
  });

  it('rejects points out of order and negative heights', () => {
    expect(wallFaceProblem([{ t: 0, h: 2 }, { t: 0.6, h: 2 }, { t: 0.4, h: 2 }, { t: 1, h: 2 }], flat(0), 4))
      .toBe('Top points must run in order along the wall. Make each distance larger than the one before it.');
    expect(wallFaceProblem(flat(2), [{ t: 0, h: -0.1 }, { t: 1, h: 0 }], 4))
      .toBe('Bottom heights cannot be below the base. Set them to 0 or more.');
  });

  it('accepts a valid face, including a gable triangle that meets the foot at its ends', () => {
    expect(wallFaceProblem([{ t: 0, h: 2.9 }, { t: 0.5, h: 2 }, { t: 1, h: 2.9 }], [{ t: 0, h: 0 }, { t: 1, h: 1 }], 3)).toBeNull();
    expect(wallFaceProblem([{ t: 0, h: 0 }, { t: 0.5, h: 3 }, { t: 1, h: 0 }], flat(0), 6)).toBeNull();
  });
});

// House 8 m (x) by 6 m (y), eaves at 5 m, ridge along x at y = 3, 45° pitch (ridge at 8 m).
const roof = (id: string, coordinates: Array<[number, number]>): BuildingElementOpaque => ({
  id,
  name: id,
  type: 'BuildingElementOpaque',
  zoneId: 'z',
  pitch: 45,
  base_height: 5,
  width: 0,
  height: 0,
  area: 0,
  coordinates: coordinates.map(([x, y]) => ({ x, y, z: 0 })),
}) as BuildingElementOpaque;
const front = roof('Front roof', [[0, 0], [8, 0], [8, 3], [0, 3]]);
const rear = roof('Rear roof', [[8, 6], [0, 6], [0, 3], [8, 3]]);
const wall = (a: [number, number], b: [number, number], extra?: Record<string, unknown>): BuildingElementOpaque => ({
  id: 'w',
  name: 'Loft wall',
  type: 'BuildingElementOpaque',
  zoneId: 'z',
  pitch: 90,
  base_height: 5,
  width: Math.hypot(b[0] - a[0], b[1] - a[1]),
  height: 2.9,
  area: 0,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  ...(extra ? { extra_json: extra } : {}),
}) as BuildingElementOpaque;
const derive = (w: Element, edge: 'top' | 'bottom', elements: Element[] = [front, rear]) =>
  deriveWallEdgeFromRoofs(w, elements, [], 0, edge);

describe('wallLeavesRoofsAtM', () => {
  it('says where a wall runs out from under the roofs', () => {
    // From y = 4 out past the rear eaves (y = 6) to y = 7.
    expect(wallLeavesRoofsAtM(wall([2, 4], [2, 7]), [front, rear])).toBe(2);
    expect(wallLeavesRoofsAtM(wall([2, 1], [2, 5]), [front, rear])).toBeNull();
  });
});

describe('deriveWallEdgeFromRoofs', () => {
  it('fits a bottom edge to a single slope', () => {
    // Runs up the rear slope from the eaves (y = 6) towards the ridge, stopping at y = 4.
    const fit = derive(wall([2, 6], [2, 4]), 'bottom');
    expect(fit?.roofNames).toEqual(['Rear roof']);
    expect(fit?.profile).toEqual([{ t: 0, h: 0 }, { t: 1, h: 2 }]);
  });

  it('breaks a bottom edge at the ridge when the wall crosses it', () => {
    const fit = derive(wall([2, 1], [2, 5]), 'bottom');
    expect(fit?.roofNames).toEqual(['Front roof', 'Rear roof']);
    expect(fit?.profile).toEqual([{ t: 0, h: 1 }, { t: 0.5, h: 3 }, { t: 1, h: 1 }]);
  });

  it('clamps to the foot past the eaves, with a breakpoint at the roof edge', () => {
    // From y = 4 out past the rear eaves to y = 7.
    const fit = derive(wall([2, 4], [2, 7]), 'bottom');
    expect(fit?.profile).toEqual([{ t: 0, h: 2 }, { t: 2 / 3, h: 0 }, { t: 1, h: 0 }]);
  });

  it('steps down to the foot where the wall runs off a roof edge above the foot', () => {
    // From y = 1 on the front slope out past the gable end (x = 8) to x = 10.
    const fit = derive(wall([6, 1], [10, 1]), 'bottom');
    expect(fit?.profile).toEqual([{ t: 0, h: 1 }, { t: 0.5, h: 1 }, { t: 0.50125, h: 0 }, { t: 1, h: 0 }]);
  });

  it('returns null with no roof under the wall', () => {
    expect(derive(wall([20, 0], [20, 4]), 'bottom')).toBeNull();
  });

  it('fits a gable wall top to the gable triangle with a ridge breakpoint', () => {
    const gable = wall([0, 0], [0, 6]);
    const fit = derive(gable, 'top');
    expect(fit?.profile).toEqual([{ t: 0, h: 0 }, { t: 0.5, h: 3 }, { t: 1, h: 0 }]);
    const area = getElementGrossArea(wall([0, 0], [0, 6], {
      geometry_face: { kind: 'profiled-line-face', top_profile: fit!.profile, bottom_profile: flat(0), top_mode: 'roof' },
    }));
    expect(area).toBeCloseTo((6 * 3) / 2);
  });

  it('adds the rectangle below the eaves when the gable wall starts a storey lower', () => {
    const fit = derive({ ...wall([0, 0], [0, 6]), base_height: 2.5 }, 'top');
    expect(fit?.profile).toEqual([{ t: 0, h: 2.5 }, { t: 0.5, h: 5.5 }, { t: 1, h: 2.5 }]);
    const area = getElementGrossArea({ ...wall([0, 0], [0, 6], {
      geometry_face: { kind: 'profiled-line-face', top_profile: fit!.profile, bottom_profile: flat(0) },
    }), base_height: 2.5 });
    expect(area).toBeCloseTo(6 * 2.5 + (6 * 3) / 2);
  });

  it('fits a gable wall drawn a few centimetres outside the roof outline', () => {
    expect(derive(wall([-0.064, 0], [-0.03, 6]), 'top')?.profile)
      .toEqual([{ t: 0, h: 0 }, { t: 0.5, h: 3 }, { t: 1, h: 0 }]);
  });

  it('stops a wall under a cold loft at the ceiling, not the gable above it', () => {
    // The roofs' base (5 m) is the loft ceiling. A wall from 2.5 m fits to 2.5 m above its foot:
    // 6 × 2.5 = 15 m², where the gable fit would add the 9 m² triangle of loft.
    const cold = [{ ...front, is_unheated_pitched_roof: true }, { ...rear, is_unheated_pitched_roof: true }];
    const fit = derive({ ...wall([0, 0], [0, 6]), base_height: 2.5 }, 'top', cold);
    expect(fit?.profile.map((p) => p.h)).toEqual([2.5, 2.5, 2.5]); // a point where the roofs meet
    expect(fit?.roofNames).toEqual(['Front roof', 'Rear roof']);
    const area = getElementGrossArea({ ...wall([0, 0], [0, 6], {
      geometry_face: { kind: 'profiled-line-face', top_profile: fit!.profile, bottom_profile: flat(0) },
    }), base_height: 2.5 });
    expect(area).toBeCloseTo(15);
  });

  it('stops a wall under a cold loft at the loft floor the 3D view draws, not the slope\'s base', () => {
    // The slopes start 0.6 m above the loft floor (base 5.6 m); the storey's walls stop at 5 m, and
    // a knee wall in the roof runs from 5 m to 5.6 m. The loft floor is 5 m, in 3D and here.
    const on = (r: BuildingElementOpaque) => ({ ...r, base_height: 5.6, is_unheated_pitched_roof: true, coordinates: r.coordinates.map((q) => ({ ...q, z: 1 })) });
    const cold = [on(front), on(rear)];
    const storeyWall = { ...wall([8, 0], [8, 6]), id: 'storey', base_height: 2.5, height: 2.5 };
    const knee = { ...wall([1, 0], [7, 0]), id: 'knee', base_height: 5, height: 0.6, coordinates: [{ x: 1, y: 0, z: 1 }, { x: 7, y: 0, z: 1 }] };
    const elements = [...cold, storeyWall, knee] as Element[];
    expect(getUnheatedPitchedRoofCeilingElevationM(cold[0]!, elements, []).value).toBe(5);
    const fit = derive({ ...wall([0, 0], [0, 6]), base_height: 2.5 }, 'top', elements);
    expect(fit?.profile.map((p) => p.h)).toEqual([2.5, 2.5, 2.5]);
  });

  // The storey F2 over an F1 wall: its walls round the 8 × 6 m house.
  const storeyOn = (z: number) => ([[[0, 0], [8, 0]], [[8, 0], [8, 6]], [[8, 6], [0, 6]], [[0, 6], [0, 0]]] as Array<[[number, number], [number, number]]>)
    .map(([a, b], i) => ({ ...wall(a, b), id: `up${i}`, name: `Up ${i}`, coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }] }));
  const on = (z: number) => ({ ...wall([0, 0], [0, 6]), coordinates: [{ x: 0, y: 0, z }, { x: 0, y: 6, z }] });
  const roofsOn = (z: number) => [front, rear].map((r) => ({ ...r, coordinates: r.coordinates.map((q) => ({ ...q, z })) }));

  // A wall that stops under the storey above fits only to the roofs of its own storey: the roof two storeys up is
  // over the storey above, not over the wall.
  it('fits a wall under the storey above only to the roofs of its own storey', () => {
    // A roof drawn on the wall's storey (a room in the roof) or the one above (the roof over the storey).
    expect(derive(on(1), 'top', roofsOn(1))?.profile).toEqual([{ t: 0, h: 0 }, { t: 0.5, h: 3 }, { t: 1, h: 0 }]);
    expect(derive(on(0), 'top', roofsOn(1))?.profile).toEqual([{ t: 0, h: 0 }, { t: 0.5, h: 3 }, { t: 1, h: 0 }]);
    // A roof over another storey.
    expect(derive(on(0), 'top', [...roofsOn(2), ...storeyOn(1)])).toBeNull();
    expect(derive(on(2), 'top', roofsOn(1))).toBeNull();
    expect(derive(on(0), 'bottom', roofsOn(2))).toBeNull();
    expect(wallLeavesRoofsAtM(on(0), [...roofsOn(2), ...storeyOn(1)])).toBe(0);
    expect(wallLeavesRoofsAtM(on(0), roofsOn(1))).toBeNull();
  });

  // A wall of a double-height void (an F1 wall with no storey over it) rises to the roof drawn on F3: Under roof fits
  // it to that roof, the lowest one over its line, with the gable triangle.
  it('fits the top of a wall with no storey over it to the roof two storeys up, gable triangle included', () => {
    const hall = { ...on(0), base_height: 0, height: 5 };
    const fit = derive(hall, 'top', roofsOn(2));
    expect(fit?.profile).toEqual([{ t: 0, h: 5 }, { t: 0.5, h: 8 }, { t: 1, h: 5 }]);
    expect(fit?.roofNames).toEqual(['Front roof', 'Rear roof']);
    expect(wallLeavesRoofsAtM(hall, roofsOn(2))).toBeNull();
    // 6 × 5 m below the eaves and the 9 m² gable triangle.
    expect(getElementGrossArea({ ...hall, extra_json: {
      geometry_face: { kind: 'profiled-line-face', top_profile: fit!.profile, bottom_profile: flat(0), top_mode: 'roof' },
    } })).toBeCloseTo(6 * 5 + 9);
    // A lower roof over the line (one drawn on F2) is the one over the wall.
    const lower = roofsOn(1).map((r) => ({ ...r, id: `${r.id} low`, name: `${r.name} low`, base_height: 2.5 }));
    expect(derive(hall, 'top', [...roofsOn(2), ...lower])?.roofNames).toEqual(['Front roof low', 'Rear roof low']);
    // The bottom edge never stands on a roof above the storey over the wall.
    expect(derive(hall, 'bottom', roofsOn(2))).toBeNull();
    // A triple-height wall takes the roof three storeys up.
    expect(derive(hall, 'top', roofsOn(3))?.profile).toEqual([{ t: 0, h: 5 }, { t: 0.5, h: 8 }, { t: 1, h: 5 }]);
  });

  // The storey above over part of the wall (a floor over y 3..6 of it, its walls round it): the wall stops under it
  // there, so it does not rise to the roof two storeys up anywhere, and Under roof is greyed.
  it('gives no top fit two storeys up to a wall the storey above is over in part', () => {
    const hall = { ...on(0), base_height: 0, height: 5 };
    const upper = ([[[0, 3], [8, 3]], [[8, 3], [8, 6]], [[8, 6], [0, 6]], [[0, 6], [0, 3]]] as Array<[[number, number], [number, number]]>)
      .map(([a, b], i) => ({ ...wall(a, b), id: `part${i}`, name: `Part ${i}`, coordinates: [{ x: a[0], y: a[1], z: 1 }, { x: b[0], y: b[1], z: 1 }] }));
    expect(derive(hall, 'top', [...roofsOn(2), ...upper])).toBeNull();
    expect(wallLeavesRoofsAtM(hall, [...roofsOn(2), ...upper])).toBe(0);
  });

  it('gives no top fit when part of the wall line has no roof over it', () => {
    expect(derive(wall([0, 4], [0, 8]), 'top')).toBeNull();
  });

  it('marks a snapshot stale after the pitch changes, and fresh after a re-fit', () => {
    const gable = wall([0, 0], [0, 6]);
    const stored = derive(gable, 'top')!.profile;
    const steeper = [{ ...front, pitch: 50 }, { ...rear, pitch: 50 }];
    const refit = derive(gable, 'top', steeper)!.profile;
    expect(isRoofSnapshotStale(stored, refit)).toBe(true);
    expect(isRoofSnapshotStale(refit, derive(gable, 'top', steeper)!.profile)).toBe(false);
    expect(isRoofSnapshotStale(stored, null)).toBe(true);
  });
});

// A loft on one slope: roof eaves at y = 11.35, 0.7 m above the loft floor (roof base 6.3 m,
// wall foot 5.6 m), rising at 40° towards y = 15.22. Walls are 2.6 m tall with a flat top.
describe('deriveWallEdgeFromRoofs on a loft slope', () => {
  const slope = { ...roof('Pitched Roof (S) 1', [[-29.7, 11.35], [-25, 11.35], [-25, 15.22], [-29.7, 15.22]]), pitch: 40, base_height: 6.3 };
  const tan = Math.tan((40 * Math.PI) / 180);
  const loftWall = (y0: number, y1: number) => ({ ...wall([-26.2, y0], [-26.2, y1]), base_height: 5.6, height: 2.6 });
  const fit = (y0: number, y1: number) =>
    deriveWallEdgeFromRoofs(loftWall(y0, y1), [slope], [], 0, 'bottom', flat(2.6));

  it('follows the roof through the top of a wall running up the slope, and says where', () => {
    const bottom = fit(12.0, 14.6)!.profile;
    const through = (11.35 + 1.9 / tan - 12.0) / 2.6; // where the roof reaches the 2.6 m top
    expect(bottom.map((p) => p.h)).toEqual([1.25, 2.6, 3.43]);
    expect(bottom[1]!.t).toBeCloseTo(through, 6);
    expect(wallFaceProblem(flat(2.6), bottom, 2.6)).toBe('Top must be above bottom (from 1.61 m to 2.60 m). Raise the top or lower the bottom there.');
  });

  it('fits a loft cheek wall that stays under the top', () => {
    const bottom = fit(11.6, 13.0)!.profile;
    expect(bottom).toEqual([
      { t: 0, h: Math.round((0.7 + 0.25 * tan) * 100) / 100 },
      { t: 1, h: Math.round((0.7 + 1.65 * tan) * 100) / 100 },
    ]);
    expect(bottom.map((p) => p.h)).toEqual([0.91, 2.08]);
    expect(wallFaceProblem(flat(2.6), bottom, 1.4)).toBeNull();
  });
});

describe('profiled wall export scalars', () => {
  const profiled = (top: ProfilePoint[], bottom: ProfilePoint[]) =>
    wall([0, 0], [4, 0], { geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: bottom } });

  it('exports base_height as foot + lowest bottom point, and import undoes it', () => {
    const el = profiled(flat(3), [{ t: 0, h: 0.4 }, { t: 1, h: 1.2 }]);
    const exp = getAreaBasedElementExportGeometry(el);
    expect(exp.baseHeight).toBe(5.4);
    expect(wallFootFromExportedBaseHeight(exp.baseHeight, el.extra_json)).toBe(5);
  });

  it('computes a trapezoid wall area from the polygon', () => {
    const el = profiled([{ t: 0, h: 2 }, { t: 1, h: 3 }], flat(0));
    expect(getElementGrossArea(el)).toBe(10);
    expect(getAreaBasedElementExportGeometry(el)).toEqual({ width: 4, height: 2.5, baseHeight: 5 });
  });

  it('leaves a flat wall without a face unchanged', () => {
    const el = { ...wall([0, 0], [4, 0]), height: 2.5 };
    expect(getAreaBasedElementExportGeometry(el)).toEqual({ width: 4, height: 2.5, baseHeight: 5 });
    expect(getElementGrossArea(el)).toBe(10);
  });

  it('gives an invalid face no area instead of a folded polygon', () => {
    const el = profiled(flat(1), flat(2));
    expect(getElementGrossArea(el)).toBe(0);
  });
});

// Every wall of the roof fixtures, fitted as the wall shape rows ask: "Under roof" over its
// current bottom, "On roof" under its current top. "Under roof" never lies on the bottom along a
// stretch longer than 1 cm, nor below it.
describe('roof fits never give a zero-height wall', () => {
  const dir = join(import.meta.dirname, '../../geometry/__fixtures__/roofs');
  it.each(readdirSync(dir).filter((f) => f.endsWith('.csv')))('%s', (file) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(dir, file), 'utf8'));
    const elements = Object.values(store.getState().elementsById) as Element[];
    const floors = withEffectiveStoreyHeights(store.getState().floors, elements);
    const rows: string[] = [];
    for (const w of elements.filter((e) => e.coordinates?.length === 2 && (e as { pitch?: number }).pitch === 90 && e.type !== 'BuildingElementTransparent')) {
      const h = (w as { height?: number }).height ?? 0;
      const top = deriveWallEdgeFromRoofs(w, elements, floors, 0, 'top', flat(0))?.profile;
      const bottom = deriveWallEdgeFromRoofs(w, elements, floors, 0, 'bottom', flat(h))?.profile;
      for (const [upper, lower, label] of [[top, flat(0), 'Under roof'], [flat(h), bottom, 'On roof']] as const) {
        if (!upper || !lower) continue;
        const ts = wallFaceBreakpoints(upper, lower);
        const gap = (t: number) => interpolateProfileHeight(upper, t) - interpolateProfileHeight(lower, t);
        const length = (w as { width: number }).width;
        if (label === 'On roof') {
          // "On roof" follows the roof through the top, and the wall then says where: never the whole wall.
          if (ts.every((t) => gap(t) <= 1e-9)) rows.push(`${w.name} ${label}: no height`);
          continue;
        }
        if (ts.some((t, i) => i > 0 && (t - ts[i - 1]!) * length > 0.01 && gap(ts[i - 1]!) <= 1e-9 && gap(t) <= 1e-9)) rows.push(`${w.name} ${label}: no height`);
        if (ts.some((t) => gap(t) < -1e-9)) rows.push(`${w.name} ${label}: below the bottom`);
      }
    }
    expect(rows).toEqual([]);
  });
});

describe('the points of an edge Vulcan draws, stored in order', () => {
  it('drops a point that rounds onto the next, as released wall tops did, and keeps released values to the bit', () => {
    // Three points at the ridge, one height: one stays.
    expect(profileInOrder([{ t: 0, h: 0 }, { t: 0.4999996, h: 2.2 }, { t: 0.5000001, h: 2.2 }, { t: 0.5000004, h: 2.2 }, { t: 1, h: 0 }], 5))
      .toEqual([{ t: 0, h: 0 }, { t: 0.5, h: 2.2 }, { t: 1, h: 0 }]);
    // The first point is never pushed below 0.
    expect(profileInOrder([{ t: 0, h: 1 }, { t: 0.0001, h: 2 }, { t: 1, h: 2 }], 3).every((p) => p.t >= 0)).toBe(true);
    // As a gable rounded t before (to 2 decimals in millimetres per metre), to the bit.
    for (const t of [0.8632, 0.86320004, 0.123456789, 2 / 3]) {
      expect(profileInOrder([{ t: 0, h: 0 }, { t, h: 3 }, { t: 1, h: 0 }], 5)[1]!.t).toBe(Math.round(t * 1000 * 100) / 100 / 1000);
    }
  });
});
