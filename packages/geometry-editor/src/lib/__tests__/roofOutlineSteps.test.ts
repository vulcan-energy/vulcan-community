// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A step under 0.3 m in a storey's walls under a fitted roof (`simplify`): the outline puts it on the
// longer wall's line (of two as long, the outer line, or the roof's own side of a wall of the house
// above), but never a line past the other wall: the roof keeps to the walls. A roof an earlier fit drew onto
// the wrong line is fitted again on open
// (`straightenedJogRoofsOnOpen`). Each roof is held to the areas worked out by hand.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { getHemieBundle, getHemieBundleMembers, parseRoofRole } from '../hemieBundles';
import { nextEdgeType } from '../../components/canvas/RoofPartChips';
import { abutsNeverValid, drawRoofPart, edgeChoices, fitRoofPart, fittedRoofAnchors, roofParameters, roofEdgeTypes, roofPartFit, roofRefitOffered, shapeEdges, type RoofParameters } from '../roofPart';
import { roofOutline, storeyOutline } from './drawnOutline';
import { planarPolygonArea3D } from '../planarPolygonArea';
import { createGeometryStore } from '../../stores/geometryStore';
import { CURRENT_VULCAN_WRITER, withWriterRow } from '../../geometry/io/openFixes';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type XY = [number, number];
let n = 0;
const wall = (name: string, a: XY, b: XY, level = 0) => ({
  id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: level }, { x: b[0], y: b[1], z: level }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 2.5 * level,
}) as unknown as Element;
/** A plan turned to `deg` about the origin, its corners rounded to `places` decimals, as a map or the address estimate draws it. */
const turn = (deg: number, places: number) => ([x, y]: XY): XY => {
  const [c, s, k] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 10 ** places];
  return [Math.round((x * c - y * s) * k) / k, Math.round((x * s + y * c) * k) / k];
};
const ring = (corners: Array<[string, XY]>, to: (p: XY) => XY) => corners.map(([name, a], i) => wall(name, to(a), to(corners[(i + 1) % corners.length]![1])));
const sweep = [0, 17, 33, 90, 229].flatMap((deg) => [2, 3].map((places) => ({ deg, places })));

/** Each gable's area (m², by its wall), the ridge height, the plan and the slopes' area of a fit. */
function measured(walls: Element[], p: RoofParameters) {
  const outline = storeyOutline(walls, p.level, p.at)!;
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) throw new Error(fit.problem);
  const length = (i: number) => Math.hypot(outline.edges[i]!.b.x - outline.edges[i]!.a.x, outline.edges[i]!.b.y - outline.edges[i]!.a.y);
  const gables = Object.fromEntries(fit.gables.map((g) => [outline.edges[g.edge]!.wall,
    length(g.edge) * g.profile.reduce((s, q, i) => (i ? s + ((q.t - g.profile[i - 1]!.t) * (q.h + g.profile[i - 1]!.h)) / 2 : s), 0)]));
  return {
    gables,
    faces: fit.faces.length,
    ridge: fit.ridge.height,
    plan: fit.faces.reduce((s, f) => s + planarPolygonArea3D(f.ring.map((q) => ({ ...q, z: 0 }))), 0),
    slopes: fit.faces.reduce((s, f) => s + planarPolygonArea3D(f.ring), 0),
  };
}

describe('a step in the walls under a fitted roof', () => {
  /** A house 10 × 6 with a step `step` m out part way along its front or its east wall, or a chimney breast `step` m out of its east wall. */
  const stepped = (step: number, where: 'front' | 'east' | 'chimney'): Array<[string, XY]> => (where === 'front'
    ? [['Front a', [0, 0]], ['Step', [3, 0]], ['Front b', [3, step]], ['East', [10, step]], ['Rear', [10, 6]], ['West', [0, 6]]]
    : where === 'east'
      ? [['Front', [0, 0]], ['East a', [10, 0]], ['Step', [10, 3]], ['East b', [10 + step, 3]], ['Rear', [10 + step, 6]], ['West', [0, 6]]]
      : [['Front', [0, 0]], ['East a', [10, 0]], ['Ch S', [10, 2.4]], ['Ch E', [10 + step, 2.4]], ['Ch N', [10 + step, 3.6]], ['East b', [10, 3.6]], ['Rear', [10, 6]], ['West', [0, 6]]]);
  const planArea = (pts: Array<{ x: number; y: number }>) => Math.abs(pts.reduce((s, q, i) => s + q.x * pts[(i + 1) % pts.length]!.y - pts[(i + 1) % pts.length]!.x * q.y, 0)) / 2;

  it('a 0.2 m step in the front: the front goes on the longer wall\'s line, Front b\'s, not the line before the step', () => {
    for (const deg of [0, 90, 229]) {
      for (const places of [2, 3]) {
        const to = turn(deg, places);
        const [x, y] = to([5, 3]);
        // By hand: Front b is 7 m of the 10, 0.2 m out: the plan 10 × 5.8 = 58 m². (Front a's line gave 60.)
        const outline = storeyOutline(ring(stepped(0.2, 'front'), to), 0, { x, y })!;
        expect(Math.abs(planArea(outline.edges.map((e) => e.a)) - 58), `${deg}° to ${places} places`).toBeLessThan(0.03);
      }
    }
  });

  it('a step just under 0.3 m between eaves is straightened; one of 0.3 m is kept', () => {
    const to = turn(0, 3);
    const at = { x: 5, y: 3 };
    expect(storeyOutline(ring(stepped(0.29, 'front'), to), 0, at)!.edges).toHaveLength(4);
    expect(storeyOutline(ring(stepped(0.3, 'front'), to), 0, at)!.edges).toHaveLength(6);
  });

  /** A house 10 m wide, 6 m deep at its west end, its front in runs `[length, y]` from the west. */
  const front = (runs: Array<[number, number]>): Array<[string, XY]> => {
    let x = 0;
    const out: Array<[string, XY]> = [];
    runs.forEach(([length, y], i) => {
      if (i > 0) out.push([`Step ${i}`, [x, runs[i - 1]![1]]]);
      out.push([`Front ${i + 1}`, [x, y]]);
      x += length;
    });
    const last = runs[runs.length - 1]![1];
    return [...out, ['East', [10, last]], ['Rear', [10, 6]], ['West', [0, 6]]];
  };

  for (const [what, runs, plan, bearings] of [
    // By hand: each step goes on the longer run's line, so the whole front ends on Front 3's line: 10 × 5.8 = 58 m².
    ['two 0.1 m steps with a 1.5 m run between (3, 1.5 and 5.5 m)', [[3, 0], [1.5, 0.1], [5.5, 0.2]], 58],
    // By hand: each merge keeps the longer line, which is Front 1's or Front 4's by the order the steps merge in:
    // the plan 10 × 6 = 60 m² or 10 × 5.7 = 57 m², never between.
    // At 17° and 229° the storey's outline (`wallOutlineRings`) already draws a 2 m run as a slant: a fault before this rule.
    ['a stair of three 0.1 m steps (2, 2, 2 and 4 m)', [[2, 0], [2, 0.1], [2, 0.2], [4, 0.3]], [57, 60], [0, 33, 90]],
  ] as Array<[string, Array<[number, number]>, number | number[], number[]?]>) {
    it(`${what}: one front edge, two slopes, at each bearing`, () => {
      for (const { deg, places } of sweep.filter((b) => !bearings || bearings.includes(b.deg))) {
        const to = turn(deg, places);
        const [x, y] = to([5, 3]);
        const walls = ring(front(runs), to);
        const p = { level: 0, at: { x, y }, edges: { East: 'gable', West: 'gable' } } as RoofParameters;
        const at = `${deg}° to ${places} places`;
        expect(storeyOutline(walls, 0, p.at)!.edges, at).toHaveLength(4);
        const got = measured(walls, p);
        expect(got.faces, at).toBe(2);
        expect(Math.min(...[plan].flat().map((v) => Math.abs(got.plan - v))), at).toBeLessThan(0.1);
      }
    });
  }

  it('a step of 0.35 m beside a merged 0.2 m jog stays, though the merge leaves it 0.15 m', () => {
    for (const { deg, places } of sweep) {
      const to = turn(deg, places);
      const [x, y] = to([5, 3]);
      // Front 2 merges onto Front 1's line (6 m against 1 m): its corner at Front 3 is then 0.15 m off, a step of the walls' 0.35 m.
      const outline = storeyOutline(ring(front([[6, 0], [1, 0.2], [3, -0.15]]), to), 0, { x, y })!;
      expect(outline.edges, `${deg}° to ${places} places`).toHaveLength(6);
    }
  });

  for (const step of [0.06, 0.08, 0.1]) {
    it(`a ${step} m step between eaves, the plan rounded to 2 places: one front edge on the longer wall's line, no gap, at each bearing`, () => {
      for (const deg of [0, 17, 33, 90, 229]) {
        const to = turn(deg, 2);
        const [x, y] = to([5, 3]);
        const p = { level: 0, at: { x, y }, edges: { East: 'gable', West: 'gable' } } as RoofParameters;
        const outline = storeyOutline(ring(stepped(step, 'front'), to), 0, p.at)!;
        const what = `${deg}°`;
        expect(outline.edges.filter((e) => e.wall.startsWith('Front') || e.wall === 'Step'), what).toHaveLength(1);
        // By hand: the front on Front b's line, 7 m of the 10: the plan 10 × (6 - step), each gable (6 - step)² / 4.
        // At some bearings the storey's outline (`wallOutlineRings`) already draws the step as a slant: the plan is between.
        // Either way the two slopes cover the whole outline: no gap at the step.
        const got = measured(ring(stepped(step, 'front'), to), p);
        expect(got.faces, what).toBe(2);
        expect(Math.abs(got.plan - planArea(outline.edges.map((e) => e.a))), what).toBeLessThan(0.01);
        expect(got.plan, what).toBeGreaterThan(10 * (6 - step) - 0.1);
        expect(got.plan, what).toBeLessThan(60.1);
        expect(Object.values(got.gables).reduce((a, b) => a + b, 0), what).toBeCloseTo(got.plan / 10 * (got.plan / 10) / 2, 0);
      }
    });
  }

  it('a step in a gable wall, both its walls gables: two slopes and two whole gables, at each bearing', () => {
    for (const { deg, places } of sweep) {
      const to = turn(deg, places);
      const [x, y] = to([5, 3]);
      const got = measured(ring(stepped(0.1, 'east'), to), { level: 0, at: { x, y }, edges: { 'East a': 'gable', 'East b': 'gable', West: 'gable' } } as RoofParameters);
      const what = `${deg}° to ${places} places`;
      // By hand: East a and East b are as long, but the outer line runs 0.1 m past East a, so the outline takes the inner
      // line: the plan 10 × 6, the gables 2 × 6 × 3 / 2 = 18 m².
      // At 33° the storey's outline (`wallOutlineRings`) already draws the step as a slant: its plan is between.
      expect(got.faces, what).toBe(2);
      expect(Object.values(got.gables).reduce((a, b) => a + b, 0), what).toBeCloseTo(18, 1);
      expect(got.plan, what).toBeGreaterThan(59.95);
      expect(got.plan, what).toBeLessThan(60.7);
    }
  });

  it('a chimney breast 0.2 m out of a gable wall: two slopes and two whole gables, at each bearing', () => {
    for (const { deg, places } of sweep) {
      const to = turn(deg, places);
      const [x, y] = to([5, 3]);
      const got = measured(ring(stepped(0.2, 'chimney'), to), { level: 0, at: { x, y }, edges: { 'East a': 'gable', 'East b': 'gable', West: 'gable' } } as RoofParameters);
      const what = `${deg}° to ${places} places`;
      // By hand: the breast is straightened back onto the wall's line, the longer: the plan 10 × 6, the gables 18 m².
      expect(got.faces, what).toBe(2);
      expect(Object.values(got.gables).reduce((a, b) => a + b, 0), what).toBeCloseTo(18, 1);
      expect(Math.abs(got.plan - 60), what).toBeLessThan(0.1);
    }
  });

  it('a room in the roof with a Length over a 0.1 m step between eaves: Vulcan fits it, at each bearing', () => {
    for (const { deg, places } of sweep) {
      const to = turn(deg, places);
      const [x, y] = to([5, 3]);
      const walls = ring(stepped(0.1, 'front'), to);
      const p = { level: 0, at: { x, y }, edges: { East: 'gable', West: 'gable' }, use: 'room', roomLength: 4, roomPosition: 'West', maxCeilingHeight: 2.3, kneeWallHeight: 1 } as unknown as RoofParameters;
      const fit = fitRoofPart(storeyOutline(walls, 0, p.at)!, p);
      expect('problem' in fit ? fit.problem : null, `${deg}° to ${places} places`).toBeNull();
    }
  });

  it('a step in a wall of the house above a lean-to, the walls as long: the lean-to stays on its own side', () => {
    for (const { deg, places } of sweep) {
      const to = turn(deg, places);
      // A storey 8 × 6 with its rear 3 m at y 6 and 3 m at y 5.75; below it a floor to y 9.
      const lower = ring([['G0', [0, 0]], ['G1', [8, 0]], ['G2', [8, 5.75]], ['G3', [6, 5.75]], ['G4', [6, 9]], ['G5', [0, 9]]], to);
      const upper = ring([['Up0', [0, 0]], ['Up1', [8, 0]], ['Up2', [8, 5.75]], ['Up3', [3, 5.75]], ['Up4', [3, 6]], ['Up5', [0, 6]]], to)
        .map((w) => ({ ...w, coordinates: w.coordinates.map((q) => ({ ...q, z: 1 })) }) as Element);
      const [x, y] = to([3, 8]);
      const outline = storeyOutline([...lower, ...upper], 0, { x, y })!;
      // By hand: on the line of Up4, the inner one, 6 × 3 = 18 m², and G5 keeps its own edge, 3 m long.
      const what = `${deg}° to ${places} places`;
      expect(Math.abs(planArea(outline.edges.map((e) => e.a)) - 18), what).toBeLessThan(0.1);
      expect(outline.edges.find((e) => e.wall === 'G5')!.fixed, what).toBeNull();
    }
  });

  describe('a lean-to room in the roof against a house wall with two steps (rooms_per_part)', () => {
    const csv = readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/lean_to_two_steps_at_229_degrees.csv'), 'utf8');
    const named = (s: ReturnType<typeof createGeometryStore>, name: string) => Object.values(s.getState().elementsById).find((e) => e.name === name)! as Element & { area: number; width: number };
    const slopesOf = (s: ReturnType<typeof createGeometryStore>, roof: string) => {
      const all = Object.values(s.getState().elementsById);
      const anchor = all.find((e) => roofParameters(e) && getHemieBundle(e)!.bundle_name === roof)!;
      return getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id).filter((m) => m.coordinates.length > 2);
    };

    /**
     * The model as the earlier fit saved it: each roof fitted with `Up N0` to `Up N4` straight on the line
     * before the 0.28 m steps, where the earlier rule put its edge (Roof 1 goes from N0 to N4: Up N0's line;
     * Roof 2 the other way: Up N4's), then the walls back, and each roof's outline the earlier rule's
     * (`storeyOutline` with the rule before writer 10), saved by writer 9.
     */
    const earlierFit = () => {
      const s = createGeometryStore();
      s.getState().loadFromCSV(csv);
      const [n0, n1, n2, n3, n4] = ['Up N0', 'Up N1', 'Up N2', 'Up N3', 'Up N4'].map((name) => named(s, name));
      const steps = [n1!, n3!, n4!].map(({ id: _, ...e }) => e);
      /** The point of the line through `a` and `b` nearest `q`. */
      const onLine = (a: Element['coordinates'][number], b: Element['coordinates'][number], q: Element['coordinates'][number]) => {
        const k = ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
        return { ...q, x: a.x + k * (b.x - a.x), y: a.y + k * (b.y - a.y) };
      };
      const [a0, b0] = n0!.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
      const [a4, b4] = n4!.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
      // Up N2 runs on to the end of Up N4, which is on Up N0's line to 0.03 m.
      const corner = { 'Roof 1': b0, 'Roof 2': onLine(a4, b4, b0) } as const;
      s.getState().writeAs('derived', () => s.getState().removeElements([n1!.id, n3!.id, n4!.id]));
      // The earlier fit cut no slope where the floors meet: drawn with the floors out, and the floors put back after.
      const floors = Object.values(s.getState().elementsById).filter((e) => e.type === 'BuildingElementGround').map(({ id: _, ...e }) => e);
      s.getState().writeAs('derived', () => s.getState().removeElements(Object.values(s.getState().elementsById).filter((e) => e.type === 'BuildingElementGround').map((e) => e.id)));
      for (const { id } of fittedRoofAnchors(Object.values(s.getState().elementsById))) {
        const anchor = s.getState().elementsById[id]!;
        const at = corner[getHemieBundle(anchor)!.bundle_name as keyof typeof corner];
        s.getState().writeAs('derived', () => {
          s.getState().updateElement(n0!.id, { coordinates: [a0, at] } as never);
          s.getState().updateElement(n2!.id, { coordinates: [at, b4] } as never);
        });
        const drawn = drawRoofPart(s.getState(), { ...roofParameters(anchor)!, outline: undefined, eaves: undefined }, anchor);
        if ('problem' in drawn) throw new Error(drawn.problem);
      }
      s.getState().writeAs('derived', () => {
        for (const wall of [n0!, n2!]) s.getState().updateElement(wall.id, { coordinates: wall.coordinates } as never);
        s.getState().addElements([...steps, ...floors] as never);
      });
      // The writer-6 fitter saved Roof 2's slope in two pieces, cut along Up N4's line from the end of Up N4 to the
      // eaves of Ext W: the piece beside the steps Up N5 and Up N6 apart.
      const slope = slopesOf(s, 'Roof 2')[0]!;
      const ring = slope.coordinates;
      const from = ring.findIndex((q) => Math.hypot(q.x - b4.x, q.y - b4.y) < 0.01);
      const d = { x: b4.x - corner['Roof 2'].x, y: b4.y - corner['Roof 2'].y };
      let cut: { i: number; q: Element['coordinates'][number] } | null = null;
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const den = d.x * (b.y - a.y) - d.y * (b.x - a.x);
        if (cut || i === from || (i + 1) % ring.length === from || Math.abs(den) < 1e-12) return;
        const t = ((a.x - b4.x) * (b.y - a.y) - (a.y - b4.y) * (b.x - a.x)) / den;
        const u = ((a.x - b4.x) * d.y - (a.y - b4.y) * d.x) / den;
        if (t > 0 && u > 0 && u < 1) cut = { i, q: { ...a, x: b4.x + t * d.x, y: b4.y + t * d.y } };
      });
      const { i, q } = cut!;
      const walk = (start: number, end: number) => {
        const out = [];
        for (let k = start; k !== end; k = (k + 1) % ring.length) out.push(ring[k]!);
        return [...out, ring[end]!];
      };
      // From the end of Up N4 round to the cut, and from the cut round to the end of Up N4.
      const [piece, other] = [[...walk(from, i), q], [q, ...walk((i + 1) % ring.length, from)]];
      // Each piece has area, and the two hold the whole slope.
      expect(Math.min(planarPolygonArea3D(piece), planarPolygonArea3D(other))).toBeGreaterThan(0.1);
      expect(planarPolygonArea3D(piece) + planarPolygonArea3D(other)).toBeCloseTo(planarPolygonArea3D(ring), 6);
      const area = (pts: Element['coordinates']) => planarPolygonArea3D(pts) * (slope as { area: number }).area / planarPolygonArea3D(ring);
      const { id: _, ...rest } = slope;
      const tag = getHemieBundle(slope)!;
      s.getState().writeAs('derived', () => {
        s.getState().updateElement(slope.id, { coordinates: piece, area: area(piece) } as never);
        s.getState().addElements([{ ...rest, name: `${slope.name} 2`, coordinates: other, area: area(other),
          extra_json: { ...slope.extra_json, hemie_bundle: { ...tag, role: `${tag.role}:2`, parameters: undefined } } }] as never);
      });
      for (const anchor of fittedRoofAnchors(Object.values(s.getState().elementsById))) {
        const p = roofParameters(anchor)!;
        const old = storeyOutline(Object.values(s.getState().elementsById), p.level, p.at, { step: true, corner: true })!.edges.map((e) => e.a);
        // The earlier rule's outline is the one the roof was fitted to.
        expect(old).toHaveLength(p.outline!.length);
        expect(Math.max(...old.map((q, i) => Math.hypot(q.x - p.outline![i]!.x, q.y - p.outline![i]!.y)))).toBeLessThan(0.03);
        const tag = getHemieBundle(anchor)!;
        s.getState().writeAs('derived', () => s.getState().updateElement(anchor.id, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, outline: old } } } } as never));
      }
      return withWriterRow(s.getState().generateCSV(), 9);
    };

    it('an earlier fit drew it straight past the 0.28 m step, short of Ext E; opening fits it again along the wall, and saved again it opens with no notice', () => {
      const earlier = earlierFit();
      // As the earlier fit saved it: the gable on Ext E 2.92 m of the wall's 3.27 m, and two pieces of Roof 2's slope.
      expect(earlier).toMatch(/\nRoof 2 Ext N slope 2,/);
      expect(earlier).toMatch(/\nRoof 2 Ext E gable,Z,BuildingElementOpaque,[\d.]+,90,2.92,/);
      const s = createGeometryStore();
      const { notices } = s.getState().loadFromCSV(earlier);
      const text = notices.join('\n');
      // By hand: Roof 1 on the long rear wall's line, past the 1.37 m and 0.51 m walls 0.28 m behind it: 57.62 - 0.38 - 0.14 = 57.1 m².
      expect(text).toMatch(/Vulcan fitted Roof 1 again at each step under 0\.3 m in its walls: an earlier version put the roof's edge on the line before the step\. The area of its slopes changed from 59\.4[56] m² to 57\.1\d? m²\./);
      // Roof 2 loses the second piece of slope the earlier fit saved; its room takes the floor behind the short wall
      // N4 (below): 23.46 + 0.14 = 23.6 m².
      expect(text).toMatch(/Vulcan fitted Roof 2 again at each step under 0\.3 m in its walls: an earlier version put the roof's edge on the line before the step\. It now has 1 slope, not 2\. .*The room's floor area changed from [\d.]+ m² to 23\.59 m²\./);
      // The room runs on over the rest of Ext E, so the floor zone does too.
      expect(text).toContain('Ext E height changed from 2.77 m to 2.8 m, because the room in Roof 2 covers more of it now.');
      // By hand: the gable runs the whole of Ext E, 3.27 m; the room's slope covers the extension's floor, 23.46 m², and,
      // on the long house wall's line, the 0.51 × 0.28 = 0.14 m² behind the short wall N4: 23.6 m².
      expect(named(s, 'Roof 2 Ext E gable').width).toBeCloseTo(named(s, 'Ext E').width, 2);
      const plan = slopesOf(s, 'Roof 2').reduce((sum, m) => sum + planarPolygonArea3D(m.coordinates.map((q) => ({ ...q, z: 0 }))), 0);
      expect(plan).toBeCloseTo(23.6, 1);
      const saved = s.getState().generateCSV();
      expect(saved).toMatch(new RegExp(`\\nVulcanWriter,${CURRENT_VULCAN_WRITER},`));
      expect(createGeometryStore().getState().loadFromCSV(saved).notices).toEqual([]);
    });

    it('drawn again at each bearing and rounding: the room\'s gable runs the whole of Ext E and its slope covers the extension', () => {
      const opened = createGeometryStore();
      opened.getState().loadFromCSV(csv);
      const all = Object.values(opened.getState().elementsById);
      const anchors = all.filter((e) => roofParameters(e)).sort((a, b) => roofParameters(b)!.level - roofParameters(a)!.level);
      const plain = all.filter((e) => !getHemieBundle(e) || getHemieBundle(e)!.kind !== 'roof');
      for (const { deg, places } of sweep) {
        const to = turn(deg, places);
        const s = createGeometryStore();
        s.getState().addZone({ name: 'Z', floorArea: 72, height: 2.8, volume: 182 });
        const zoneId = s.getState().zones[0]!.id;
        s.getState().addElements(plain.filter((e) => e.coordinates.length === 2 && e.type === 'BuildingElementOpaque' && !(e as { is_external_door?: boolean }).is_external_door)
          .map((e) => ({ ...e, id: undefined, zoneId, coordinates: e.coordinates.map((q) => { const [x, y] = to([q.x, q.y]); return { ...q, x, y }; }) })) as never);
        for (const anchor of anchors) {
          const p = roofParameters(anchor)!;
          const [x, y] = to([p.at.x, p.at.y]);
          const drawn = drawRoofPart(s.getState(), { ...p, at: { x, y }, outline: undefined, eaves: undefined, junction: undefined });
          if ('problem' in drawn) throw new Error(drawn.problem);
        }
        const what = `${deg}° to ${places} places`;
        const ext = named(s, 'Ext E');
        expect(named(s, 'Roof 2 Ext E gable').width, what).toBeCloseTo(ext.width, 1);
        const plan = slopesOf(s, 'Roof 2').reduce((sum, m) => sum + planarPolygonArea3D(m.coordinates.map((q) => ({ ...q, z: 0 }))), 0);
        expect(Math.abs(plan - 23.6), what).toBeLessThan(0.1);
      }
    });
  });

  it('a lean-to room against a house wall with a 0.25 m step, the walls as long (rooms_per_part): it opens as saved, its gable kept', () => {
    const csv = readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/lean_to_length_short_of_the_step.csv'), 'utf8');
    const s = createGeometryStore();
    const { notices } = s.getState().loadFromCSV(csv);
    expect(notices.join('\n')).not.toMatch(/each step under 0\.3 m/);
    const all = Object.values(s.getState().elementsById);
    const p = all.map((e) => roofParameters(e)).find((q) => q && q.use === 'room')!;
    expect(p.edges?.G5).toBe('gable');
    expect(roofOutline(all, p)!.edges.find((e) => e.wall === 'G5')!.fixed).toBeNull();
  });

  describe('opening a roof an earlier fit drew onto the line before a step', () => {
    /**
     * A plan to `deg` with a roof as the earlier fit saved it: fitted over `flat`'s walls, then `walls`
     * stand where they are now, with the earlier rule's outline saved (`storeyOutline` with the rule before writer 10).
     */
    const earlier = (deg: number, flat: Array<[string, XY]>, now: Array<[string, XY]>, edges: RoofParameters['edges'], inside: XY) => {
      const to = turn(deg, 2);
      const s = createGeometryStore();
      s.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
      const zoneId = s.getState().zones[0]!.id;
      const add = (walls: Element[]) => s.getState().addElements(walls.map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const was = ring(flat, to);
      add(was);
      const [x, y] = to(inside);
      const at = { x, y };
      const drawn = drawRoofPart(s.getState(), { level: 0, at, edges } as RoofParameters);
      if ('problem' in drawn) throw new Error(drawn.problem);
      const stepped = ring(now, to);
      s.getState().writeAs('derived', () => {
        for (const e of Object.values(s.getState().elementsById).filter((w) => was.some((v) => v.name === w.name))) {
          s.getState().updateElement(e.id, { coordinates: stepped.find((w) => w.name === e.name)!.coordinates } as never);
        }
        add(stepped.filter((w) => !was.some((v) => v.name === w.name)));
      });
      const all = () => Object.values(s.getState().elementsById);
      const anchor = all().find((e) => roofParameters(e))!;
      const p = roofParameters(anchor)!;
      const old = storeyOutline(all(), 0, at, { step: true, corner: true })!.edges.map((e) => e.a);
      // The earlier rule's outline is the flat plan's, to the rounding of the turned plan.
      expect(old).toHaveLength(p.outline!.length);
      expect(Math.max(...old.map((q, i) => Math.hypot(q.x - p.outline![i]!.x, q.y - p.outline![i]!.y)))).toBeLessThan(0.03);
      const tag = getHemieBundle(anchor)!;
      s.getState().writeAs('derived', () => s.getState().updateElement(anchor.id, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, outline: old } } } } as never));
      return { s, at };
    };
    /** The house 10 × 6 with its front flush, and with Front b 0.2 m out: the earlier rule drew it onto Front a's line, 3 m of the 10. */
    const front = (deg: number) => earlier(deg, [['Front a', [0, 0]], ['Front b', [3, 0]], ['East', [10, 0]], ['Rear', [10, 6]], ['West', [0, 6]]],
      stepped(0.2, 'front'), { East: 'gable', West: 'gable' }, [5, 3]);
    const sum = (store: ReturnType<typeof createGeometryStore>) => Math.round(Object.values(store.getState().elementsById)
      .filter((e) => getHemieBundle(e)?.kind === 'roof' && parseRoofRole(getHemieBundle(e)!.role)?.kind === 'slope')
      .reduce((total, m) => total + (m as { area: number }).area, 0) * 100) / 100;

    for (const deg of [0, 33, 229]) {
      it(`fits it again on the longer wall's line, names the areas it changed, and opens again with no notice (${deg}°)`, () => {
        const { s } = front(deg);
        const opened = createGeometryStore();
        const { notices } = opened.getState().loadFromCSV(withWriterRow(s.getState().generateCSV(), 9));
        // By hand: a cold loft's slopes hold the area of the ceiling under them, the plan: 10 × 6 = 60 m² before,
        // 10 × 5.8 = 58 m² on Front b's line. (A loft's gables are walls of the storey below, not the roof's.)
        const slopes = [sum(s), sum(opened)];
        expect(Math.abs(slopes[0]! - 60)).toBeLessThan(0.1);
        expect(Math.abs(slopes[1]! - 58)).toBeLessThan(0.1);
        // The test's walls, saved with no orientation, take theirs too, in the lines after it.
        expect(notices.join('\n').match(/Roof 1/g)).toHaveLength(1);
        // One lead, the values open updated; the roof's line first under it.
        expect(notices[0]!.split('\n')[0]).toMatch(/^Opening the model drew 1 roof again, and updated \d+ values\b.*\. Save to keep them\./);
        expect(notices[0]!.split('\n')[1]).toBe("Vulcan fitted Roof 1 again at each step under 0.3 m in its walls: an earlier version put the roof's edge on the line before the step."
          + ` The area of its slopes changed from ${slopes[0]} m² to ${slopes[1]} m².`);
        const all = Object.values(opened.getState().elementsById);
        expect('fit' in roofPartFit(all, roofParameters(all.find((e) => roofParameters(e))!)!, opened.getState())).toBe(true);
        expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
      });
    }

    it('a file this writer saved is not fitted again; nor is one whose outline moved for another reason', () => {
      const { s } = front(0);
      // Saved by this writer: the roof offers Refit, as for any wall moved under it.
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(s.getState().generateCSV()).notices.join('\n')).not.toMatch(/each step under 0.3 m in its walls/);
      const all = Object.values(opened.getState().elementsById);
      expect(roofRefitOffered(all.find((e) => roofParameters(e))!, all)).toBe(true);
      // The house 1 m longer as well: the earlier rule's outline is not the saved one either.
      const longer = createGeometryStore();
      longer.getState().loadFromCSV(s.getState().generateCSV());
      const west = Object.values(longer.getState().elementsById).filter((e) => ['West', 'Front a', 'Rear'].includes(e.name));
      longer.getState().writeAs('derived', () => {
        for (const e of west) longer.getState().updateElement(e.id, { coordinates: e.coordinates.map((q) => (q.x === 0 ? { ...q, x: -1 } : q)) } as never);
      });
      expect(createGeometryStore().getState().loadFromCSV(withWriterRow(longer.getState().generateCSV(), 9)).notices.join('\n')).not.toMatch(/each step under 0.3 m in its walls/);
    });
  });
});

describe('walls in line under a fitted roof, each with its own edge type', () => {
  // A bungalow 10 × 6, its west wall a party wall, with an extension 4 (`width`) × 3 (an arm of an L) at the west end of its rear, its
  // west wall `offset` m out of line with the party wall. The house's rear wall runs on between the two rooms.
  const l = (to: (p: XY) => XY, offset = 0.01, width = 4) => [
    wall('Front', to([0, 0]), to([10, 0])),
    wall('East', to([10, 0]), to([10, 6])),
    wall('Rear', to([10, 6]), to([0, 6])),
    wall('Ext East', to([width, 6]), to([width, 9])),
    wall('Ext Rear', to([width, 9]), to([offset, 9])),
    wall('Ext West', to([offset, 9]), to([offset, 6])),
    { ...wall('Party', to([0, 6]), to([0, 0])), type: 'BuildingElementPartyWall' } as Element,
  ];
  // The same house with the extension across its whole rear: one rectangle, its sides in line with Party and East.
  const across = (to: (p: XY) => XY) => [...l(to, 0).filter((w) => !['Ext East', 'Ext Rear'].includes(w.name)), wall('Ext East', to([10, 6]), to([10, 9])), wall('Ext Rear', to([10, 9]), to([0, 9]))];
  const set = { East: 'gable', 'Ext Rear': 'gable', 'Ext West': 'eaves' } as const;
  const typed = (walls: Element[], p: RoofParameters) => {
    const outline = roofOutline(walls, p)!;
    return Object.fromEntries(roofEdgeTypes(outline, p).map((t, i) => [outline.edges[i]!.wall, t]));
  };
  const joined = (walls: Element[], p: RoofParameters) => storeyOutline(walls, 0, p.at, { corner: true }, 'joined')!.edges.map((e) => e.a);

  // Under, at and past the 2 cm at which the outline drops a corner, and a step it straightens (under 0.3 m).
  for (const offset of [0, 0.01, 0.02, 0.03, 0.1, 0.25]) {
    it(`an extension's side takes eaves in line with a party wall, which keeps its gable, ${offset} m out of line, at each bearing`, () => {
      // 0.03 m out of line, turned and to 2 places, the storey's outline (`wallOutlineRings`) leaves out the extension's room: a fault before this rule.
      for (const { deg, places } of sweep.filter((b) => offset !== 0.03 || b.places === 3)) {
        const to = turn(deg, places);
        const [x, y] = to([5, 3]);
        const what = `${deg}° to ${places} places`;
        const walls = l(to, offset);
        const p = { level: 0, at: { x, y }, edges: { ...set } } as RoofParameters;
        expect(typed(walls, p), what).toEqual({ Front: 'eaves', East: 'gable', Rear: 'eaves', 'Ext East': 'eaves', 'Ext Rear': 'gable', 'Ext West': 'eaves', Party: 'gable' });
        const outline = roofOutline(walls, p)!;
        const fit = fitRoofPart(outline, p);
        if ('problem' in fit) throw new Error(`${what}: ${fit.problem}`);
        // By hand, at 45°: the party gable is the house's, 6 m wide and 3 m high, 9 m²; the extension's own ridge is
        // 2 m up, half its 4 m width less the step, so its gable is (4 - step)² / 4.
        const area = (name: string) => {
          const g = fit.gables.find((f) => outline.edges[f.edge]!.wall === name)!;
          const e = outline.edges[g.edge]!;
          return Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) * g.profile.reduce((s, q, i) => (i ? s + ((q.t - g.profile[i - 1]!.t) * (q.h + g.profile[i - 1]!.h)) / 2 : s), 0);
        };
        expect(Math.abs(area('Party') - 9), `${what}: Party ${area('Party')}`).toBeLessThan(0.15);
        expect(Math.abs(area('Ext Rear') - 4), `${what}: Ext Rear ${area('Ext Rear')}`).toBeLessThan(0.15 + 2 * offset);
        // The slopes cover the whole plan, 60 + 12 m², with no gap.
        const covered = fit.faces.reduce((s, f) => s + planarPolygonArea3D(f.ring.map((q) => ({ ...q, z: 0 }))), 0);
        expect(Math.abs(covered - planarPolygonArea3D(outline.edges.map((e) => ({ ...e.a, z: 0 })))), what).toBeLessThan(0.02);
        expect(Math.abs(covered - 72), what).toBeLessThan(0.15 + 9 * offset);
      }
    });
  }

  it('walls in line that agree, or with no type of their own, are one edge: the roof is as before', () => {
    for (const { deg, places } of sweep) {
      const to = turn(deg, places);
      const [x, y] = to([5, 3]);
      for (const walls of [l(to), across(to)]) {
        for (const edges of [undefined, { East: 'gable' }, { East: 'gable', 'Ext West': 'gable' }] as Array<RoofParameters['edges']>) {
          const p = { level: 0, at: { x, y }, edges } as RoofParameters;
          expect(roofOutline(walls, p)!.edges.map((e) => e.a), `${deg}° to ${places} places`).toEqual(joined(walls, p));
        }
      }
    }
  });

  it('under one wing the line stays one edge, so a slope up from one wall does not flatten the gable over the other', () => {
    for (const { deg, places } of sweep) {
      const to = turn(deg, places);
      const [x, y] = to([5, 3]);
      const p = { level: 0, at: { x, y }, edges: { East: 'gable', 'Ext East': 'eaves', 'Ext West': 'eaves' } } as RoofParameters;
      expect(roofOutline(across(to), p)!.edges.map((e) => e.a), `${deg}° to ${places} places`).toEqual(joined(across(to), p));
    }
    // So too an L whose junction is swapped: the extension's wing runs through, along Party.
    const to = turn(33, 2);
    const [x, y] = to([5, 3]);
    const p = { level: 0, at: { x, y }, edges: { ...set }, junction: 1 } as RoofParameters;
    expect(roofOutline(l(to), p)!.edges.map((e) => e.a)).toEqual(joined(l(to), p));
  });

  it('picking a shape gives each line of walls one type', () => {
    const to = turn(33, 2);
    const [x, y] = to([5, 3]);
    const p = { level: 0, at: { x, y }, edges: { ...set } } as RoofParameters;
    const outline = roofOutline(l(to), p)!;
    expect(outline.edges).toHaveLength(7);
    const fit = fitRoofPart(outline, p);
    if ('problem' in fit) throw new Error(fit.problem);
    for (const shape of ['hipped', 'gable', 'mono'] as const) expect(roofOutline(l(to), { ...p, edges: shapeEdges(outline, fit, shape) })!.edges, shape).toHaveLength(6);
  });

  /** A roof an earlier editor drew with the longest wall's type over them all, as it saved it: its anchor holds `now`, as the address estimate wrote them. */
  const earlier = (deg: number, now: RoofParameters['edges']) => {
    const to = turn(deg, 2);
    const s = createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 72, height: 2.5, volume: 180 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements(l(to).map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const [x, y] = to([5, 3]);
    const drawn = drawRoofPart(s.getState(), { level: 0, at: { x, y }, edges: { East: 'gable', 'Ext Rear': 'gable' } } as RoofParameters);
    if ('problem' in drawn) throw new Error(drawn.problem);
    const anchor = s.getState().elementsById[drawn.anchorId]!;
    const p = roofParameters(anchor)!;
    expect(p.outline).toHaveLength(6);
    const tag = getHemieBundle(anchor)!;
    s.getState().writeAs('derived', () => s.getState().updateElement(anchor.id, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, edges: now } } } } as never));
    return s;
  };
  const roofOf = (s: ReturnType<typeof createGeometryStore>) => {
    const all = Object.values(s.getState().elementsById);
    const anchor = all.find((e) => roofParameters(e))!;
    return { all, anchor, p: roofParameters(anchor)! };
  };

  for (const deg of [0, 33, 229]) {
    it(`a roof an earlier editor saved with the longest wall's type over them all is fitted again on open (${deg}°)`, () => {
      const opened = createGeometryStore();
      const { notices } = opened.getState().loadFromCSV(withWriterRow(earlier(deg, { ...set }).getState().generateCSV(), 19));
      expect(notices.join('\n')).toMatch(/^Vulcan fitted Roof 1 again\. It now has 4 slopes, not 3\. Ext West and Party are in line\. Each now has its own edge type\. An earlier version gave both the edge type of the longest wall\.$/m);
      const { all, anchor, p } = roofOf(opened);
      expect(p.edges).toEqual(set);
      expect(p.outline).toHaveLength(7);
      expect(roofRefitOffered(anchor, all)).toBe(false);
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });
  }

  describe('a roof that an older open fix reads or fits again takes the type of each wall in line too, with one line', () => {
    const IN_LINE = ' Ext West and Party are in line. Each now has its own edge type. An earlier version gave both the edge type of the longest wall.';
    const openOlder = (s: ReturnType<typeof createGeometryStore>) => {
      const opened = createGeometryStore();
      const { notices, warnings } = opened.getState().loadFromCSV(withWriterRow(s.getState().generateCSV(), 1));
      expect(warnings.filter((w) => /Roof 1/.test(w))).toEqual([]);
      const { all, anchor, p } = roofOf(opened);
      expect(roofRefitOffered(anchor, all)).toBe(false);
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices.join('\n')).not.toMatch(/Roof 1/);
      const lines = notices.join('\n').split('\n').filter((x) => /fitted Roof 1 again/.test(x));
      expect(lines).toHaveLength(1);
      return { line: lines[0]!, types: typed(all, p), p };
    };

    it('eaves on the tallest wall', () => {
      const s = earlier(33, { ...set });
      s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => [id,
        e.coordinates?.length === 2 && !getHemieBundle(e) && e.name !== 'East' ? { ...e, height: 2.2 } as Element : e])) }));
      const was = roofOf(s).p.eaves;
      const { line, types, p } = openOlder(s);
      expect(p.eaves).toBe(2.2);
      expect(types).toMatchObject({ 'Ext West': 'eaves', Party: 'gable' });
      expect(line).toBe(`Vulcan fitted Roof 1 again on the walls most of its outline stands on, at 2.2 m: an earlier version fitted it to its tallest wall, at ${was} m.${IN_LINE}`);
    });

    it('a wall the storey above was drawn over', () => {
      const s = earlier(33, { ...set });
      const to = turn(33, 2);
      const over = wall('Upper East', to([10, 0]), to([10, 6]));
      s.getState().writeAs('derived', () => s.getState().addElements([{ ...over, id: undefined, zoneId: s.getState().zones[0]!.id, base_height: 2.5, coordinates: over.coordinates.map((q) => ({ ...q, z: 1 })) }] as never));
      const { line, types, p } = openOlder(s);
      expect(types).toMatchObject({ East: 'abuts', 'Ext West': 'eaves', Party: 'gable' });
      expect(p.edges).not.toHaveProperty('East');
      // The name left on East changes nothing drawn (an abuts edge reads the same), so it goes with no line.
      expect(line).toBe(`Vulcan fitted Roof 1 again. It now has 4 slopes, not 3.${IN_LINE}`);
    });

    it('a flat roof beside it', () => {
      const s = earlier(33, { ...set });
      const to = turn(33, 2);
      const flat = { name: 'Flat', type: 'BuildingElementOpaque', pitch: 0, base_height: 2.5, area: 18, coordinates: ([[7, 0], [10, 0], [10, 6], [7, 6]] as XY[]).map((q) => { const [x, y] = to(q); return { x, y, z: 1 }; }) };
      s.getState().writeAs('derived', () => s.getState().addElements([{ ...flat, zoneId: s.getState().zones[0]!.id }] as never));
      const { line, types } = openOlder(s);
      expect(types).toMatchObject({ 'Ext West': 'eaves', Party: 'gable' });
      expect(line).toBe(`Vulcan fitted Roof 1 again around Flat: an earlier version fitted the roof over the flat roof too.${IN_LINE}`);
    });
  });

  it('a saved roof whose walls in line agree opens as it was, with no line for it', () => {
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(withWriterRow(earlier(33, { East: 'gable', 'Ext Rear': 'gable' }).getState().generateCSV(), 19));
    expect(notices.join('\n')).not.toMatch(/Roof 1/);
    const { all, anchor, p } = roofOf(opened);
    expect(p.outline).toHaveLength(6);
    expect(roofRefitOffered(anchor, all)).toBe(false);
  });

  /** A store with `walls` and a roof over them, West an ordinary wall unless `walls` says so. */
  const drawnOver = (walls: Element[], at: XY, rest: Partial<RoofParameters>) => {
    const s = createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 72, height: 2.5, volume: 180 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements(walls.map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const drawn = drawRoofPart(s.getState(), { level: 0, at: { x: at[0], y: at[1] }, ...rest } as RoofParameters);
    if ('problem' in drawn) throw new Error(drawn.problem);
    s.getState().saveToHistory();
    dismissUndoToast();
    return s;
  };
  const retype = (s: ReturnType<typeof createGeometryStore>, name: string, type: string) => {
    const e = Object.values(s.getState().elementsById).find((w) => w.name === name)!;
    s.getState().updateElement(e.id, { type } as never);
  };
  const named = (walls: Element[], renames: Record<string, Partial<Element>>) => walls.map((e) => ({ ...e, ...renames[e.name] }) as Element);
  const drawnTypes = (s: ReturnType<typeof createGeometryStore>) => {
    const { all, anchor, p } = roofOf(s);
    expect(roofRefitOffered(anchor, all)).toBe(false);
    return typed(all, p);
  };
  const PARTY = 'BuildingElementPartyWall';
  const OUTSIDE = 'BuildingElementOpaque';

  describe('a wall in line with another made a party wall, or an ordinary wall, fits the roof again with a notice', () => {
    for (const deg of [0, 33]) {
      const to = turn(deg, 2);
      // 2.5 m wide, so its end is its rear wall, as the Gable ends shape has it.
      const arm = () => l(to, 0.01, 2.5);
      const every = { Front: 'eaves', East: 'gable', Rear: 'eaves', 'Ext East': 'eaves', 'Ext Rear': 'gable', 'Ext West': 'eaves', Party: 'eaves' } as const;
      const open = () => named(arm(), { Party: { type: OUTSIDE } } as never);

      for (const [label, edges] of [['every wall typed', every], ['Ext West with no type of its own', { East: 'gable', 'Ext Rear': 'gable', Party: 'eaves' }]] as const) {
        it(`the longer wall made a party wall, ${label} (${deg}°)`, () => {
          const s = drawnOver(open(), to([5, 3]), { edges: { ...edges } });
          expect(roofOf(s).p.outline).toHaveLength(6);
          retype(s, 'Party', PARTY);
          expect(currentUndoToast()?.message).toBe('Party is now a party wall, so Vulcan fitted Roof 1 again: Gable ends, party gable.');
          expect(drawnTypes(s)).toEqual({ ...every, Party: 'gable' });
          // One undo takes both back.
          s.getState().undo();
          expect(roofOf(s).p.edges).toEqual(edges);
          expect(roofOf(s).p.outline).toHaveLength(6);
        });
      }

      it(`the party wall made an ordinary wall (${deg}°)`, () => {
        const s = drawnOver(arm(), to([5, 3]), { edges: { ...set } });
        expect(roofOf(s).p.outline).toHaveLength(7);
        retype(s, 'Party', OUTSIDE);
        expect(currentUndoToast()?.message).toBe('Party is not a party wall now, so Vulcan fitted Roof 1 again: Gable ends.');
        // The whole west side is one wall of two wings, the end of neither: eaves, as the Gable ends shape writes it.
        expect(drawnTypes(s)).toEqual({ Front: 'eaves', East: 'gable', Rear: 'eaves', 'Ext East': 'eaves', 'Ext Rear': 'gable', Party: 'eaves' });
        expect(roofOf(s).p.edges!['Ext West']).toBe('eaves');
      });

      it(`the shorter wall made a party wall (${deg}°)`, () => {
        const s = drawnOver(open(), to([5, 3]), { edges: { ...every } });
        retype(s, 'Ext West', PARTY);
        expect(currentUndoToast()?.message).toBe('Ext West is now a party wall, so Vulcan fitted Roof 1 again: Gable ends, party gable.');
        expect(drawnTypes(s)).toEqual({ ...every, 'Ext West': 'gable' });
      });
    }
  });

  it('a saved roof the fit refuses keeps its planes; the notice says why, and its fix on the chip clears it', () => {
    // A vaulted roof, its extension's side stored as abuts: the party gable was drawn over both.
    const s = earlier(33, { East: 'gable', 'Ext Rear': 'gable' });
    const { anchor, p } = roofOf(s);
    const drawn = drawRoofPart(s.getState(), { ...p, use: 'vaulted' }, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
    const vaulted = roofOf(s);
    const tag = getHemieBundle(vaulted.anchor)!;
    s.getState().writeAs('derived', () => s.getState().updateElement(vaulted.anchor.id, { extra_json: { ...vaulted.anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...vaulted.p, edges: { ...vaulted.p.edges, 'Ext West': 'abuts' } } } } } as never));
    const opened = createGeometryStore();
    const { warnings } = opened.getState().loadFromCSV(withWriterRow(s.getState().generateCSV(), 19));
    expect(warnings).toContain('Vulcan could not fit Roof 1 again over its walls in line. The roof keeps its saved planes. Nothing stands above Ext West, so the roof has no wall on that side. Set Ext West to eaves, gable or half-hip.');
    expect(roofOf(opened).p.outline).toHaveLength(6);
    // The fix, as the chips on the plan do it.
    const refused: string[] = [];
    for (let k = 0; k < 4 && roofOf(opened).p.edges!['Ext West'] !== 'gable'; k += 1) {
      const now = roofOf(opened);
      const choice = edgeChoices(now.all, roofOutline(now.all, now.p)!, now.p, (type, e) => nextEdgeType(type, !abutsNeverValid(now.p, e))).find((c) => c.walls.includes('Ext West'))!;
      expect(choice.walls).toEqual(['Ext West']);
      const next = drawRoofPart(opened.getState(), { ...now.p, edges: choice.edges }, now.anchor);
      if ('problem' in next) { refused.push(next.problem); break; }
    }
    expect(refused).toEqual([]);
    expect(drawnTypes(opened)).toEqual({ Front: 'eaves', East: 'gable', Rear: 'eaves', 'Ext East': 'eaves', 'Ext Rear': 'gable', Party: 'gable' });
    const again = createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV());
    expect([again.notices, again.warnings.filter((w) => /Roof 1/.test(w))]).toEqual([[], []]);
  });

  it('each wall in line is 0.3 m or more, and one joins the next within 0.1 m', () => {
    // 10 × 6, West in two walls: `b` m long, then the rest, the two `gap` m apart (below 0: one over the other).
    const pieces = (b: number, gap: number) => {
      const walls = [wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6]), wall('Rear', [10, 6], [0, 6]), wall('West b', [0, 6], [0, 6 - b]), wall('West', [0, 6 - b - gap], [0, 0])];
      return roofOutline(walls, { level: 0, at: { x: 5, y: 3 }, edges: {} } as RoofParameters)!.edges.find((e) => e.wall === 'West')!.pieces?.length;
    };
    expect([0.28, 0.29].map((b) => pieces(b, 0))).toEqual([undefined, undefined]);
    expect([0.31, 0.32].map((b) => pieces(b, 0))).toEqual([2, 2]);
    // The storey's outline closes a gap in a straight wall to 0.05 m only, so the far side is read where they overlap.
    expect([0.05, -0.09].map((gap) => pieces(2, gap))).toEqual([2, 2]);
    expect(pieces(2, -0.11)).toBeUndefined();
  });

  it('a room in the roof sets one pitch, so a pitch stored for one wall in line does not split it', () => {
    const to = turn(33, 2);
    const [x, y] = to([5, 3]);
    const p = { level: 0, at: { x, y }, edges: { East: 'gable', 'Ext Rear': 'gable', 'Ext West': 'eaves', Party: 'eaves' }, edgePitch: { 'Ext West': 30 } } as RoofParameters;
    const walls = named(l(to), { Party: { type: OUTSIDE } } as never);
    expect(roofOutline(walls, p)!.edges).toHaveLength(7);
    expect(roofOutline(walls, { ...p, use: 'room', maxCeilingHeight: 2.3, kneeWallHeight: 1 })!.edges).toHaveLength(6);
  });
});
